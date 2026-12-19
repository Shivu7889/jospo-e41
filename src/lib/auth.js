import crypto from 'crypto';
import { createServerSupabase, createAdminSupabase } from './supabase-server';
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';

// Server-side in-memory auth cache (short 15s TTL; invalidated on admin user mutations)
const authCache = new Map();
const AUTH_CACHE_TTL = 15 * 1000;
const MAX_AUTH_CACHE_SIZE = 300;
const failedKidsCache = new Map();
const FAILED_KID_TTL = 60 * 1000;

// Seeded Supabase Auth ES256 Public JWK (eliminates ~250-350ms auth.getUser() HTTP call on cold lambdas)
const BUILTIN_SUPABASE_URL = 'https://egumwbmnvxemxousaujj.supabase.co';
const jwkKeyCache = new Map();

function getInitialSeedKey() {
  const kid = 'e4e95dc7-9876-4271-a673-be35836a87c6';
  if (!jwkKeyCache.has(kid)) {
    try {
      const pubKey = crypto.createPublicKey({
        key: {
          alg: 'ES256',
          crv: 'P-256',
          ext: true,
          key_ops: ['verify'],
          kid,
          kty: 'EC',
          use: 'sig',
          x: 'e-_Nfgcv_PQhr0MBF3KyndzpkHWzk18YnlIiAs0Ojbc',
          y: '6tIcL2b1iQrHropAnX84W6sko-B3SiLeSAFaB--AObA',
        },
        format: 'jwk',
      });
      jwkKeyCache.set(kid, pubKey);
    } catch {}
  }
  return jwkKeyCache.get(kid) || null;
}

async function getJwkPublicKey(kid) {
  if (!kid) return null;
  if (jwkKeyCache.has(kid)) return jwkKeyCache.get(kid);
  const failedUntil = failedKidsCache.get(kid);
  if (failedUntil && Date.now() < failedUntil) return null;
  getInitialSeedKey();
  if (jwkKeyCache.has(kid)) return jwkKeyCache.get(kid);

  // Refresh public JWKS from Supabase if key was rotated
  try {
    const baseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || BUILTIN_SUPABASE_URL;
    const res = await fetch(`${baseUrl}/auth/v1/.well-known/jwks.json`, { cache: 'no-store' });
    if (res.ok) {
      const jwks = await res.json();
      for (const jwk of jwks?.keys || []) {
        if (jwk.kid && jwk.kty === 'EC') {
          jwkKeyCache.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
        }
      }
    }
  } catch {}
  const resolved = jwkKeyCache.get(kid) || null;
  if (!resolved) {
    failedKidsCache.set(kid, Date.now() + FAILED_KID_TTL);
  }
  return resolved;
}

export function clearAuthCache(userId = null) {
  if (!userId) {
    authCache.clear();
    return;
  }
  for (const [key, val] of authCache.entries()) {
    if (val.user?.id === userId || val.employee?.id === userId) {
      authCache.delete(key);
    }
  }
}

function cleanExpiredCache() {
  const now = Date.now();
  for (const [key, val] of authCache.entries()) {
    if (val.expiresAt <= now) {
      authCache.delete(key);
    }
  }
  while (authCache.size >= MAX_AUTH_CACHE_SIZE) {
    const oldestKey = authCache.keys().next().value;
    if (!oldestKey) break;
    authCache.delete(oldestKey);
  }
}

/**
 * Parse Supabase SSR auth cookies locally to extract access_token and decode JWT payload.
 */
function parseSessionFromAuthCookies(authCookies) {
  try {
    if (!authCookies || authCookies.length === 0) return null;

    // Group chunked cookies by base name (e.g. sb-xxx-auth-token.0, .1) and ignore code-verifier cookies
    const groups = new Map();
    for (const c of authCookies) {
      if (!c?.name || c.name.includes('code-verifier')) continue;
      const base = c.name.replace(/\.\d+$/, '');
      if (!groups.has(base)) groups.set(base, []);
      groups.get(base).push(c);
    }

    for (const chunks of groups.values()) {
      try {
        chunks.sort((a, b) => {
          const matchA = a.name.match(/\.(\d+)$/);
          const matchB = b.name.match(/\.(\d+)$/);
          const idxA = matchA ? Number(matchA[1]) : -1;
          const idxB = matchB ? Number(matchB[1]) : -1;
          return idxA - idxB;
        });

        let rawValue = chunks.map((c) => c.value || '').join('');
        if (!rawValue) continue;

        if (rawValue.startsWith('base64-')) {
          rawValue = Buffer.from(rawValue.slice(7), 'base64url').toString('utf-8');
        } else if (rawValue.startsWith('%7B') || rawValue.startsWith('%5B')) {
          rawValue = decodeURIComponent(rawValue);
        }

        const parsed = JSON.parse(rawValue);
        const token = parsed?.access_token || (Array.isArray(parsed) ? parsed[0] : null);
        if (typeof token !== 'string') continue;

        const parts = token.split('.');
        if (parts.length !== 3) continue;
        const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf-8'));
        const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));

        return {
          token,
          signingInput: `${parts[0]}.${parts[1]}`,
          signature: parts[2],
          header,
          payload,
          cookieUser: parsed?.user || null,
        };
      } catch {
        // Ignore malformed/stale cookie group and try the next group
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Cryptographically verify Supabase ES256 JWT locally in ~0.1ms using public JWK.
 * Returns verified user object if valid and unexpired, or null to fall back to getUser().
 */
async function verifyJwtLocally(parsedSession) {
  if (!parsedSession) return null;
  const { header, payload, signingInput, signature } = parsedSession;
  if (header?.alg !== 'ES256' || !header?.kid) return null;
  if (!payload?.sub || payload?.aud !== 'authenticated') return null;

  const expectedIssuer = `${(process.env.NEXT_PUBLIC_SUPABASE_URL || BUILTIN_SUPABASE_URL).replace(/\/+$/, '')}/auth/v1`;
  if (payload.iss && payload.iss !== expectedIssuer) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec + 5) return null; // Expired or within 5s of expiry

  const pubKey = await getJwkPublicKey(header.kid);
  if (!pubKey) return null;

  const isValid = crypto.verify(
    'sha256',
    Buffer.from(signingInput),
    { key: pubKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url')
  );

  if (!isValid) return null;

  return {
    id: payload.sub,
    email: payload.email || null,
    role: payload.role || 'authenticated',
    exp: payload.exp,
  };
}

function authorizeEmployee(employee, { allowedRoles, requireActive }) {
  if (requireActive && !employee.is_active) {
    return NextResponse.json(
      { success: false, error: 'Your account has been deactivated. Contact an administrator.' },
      { status: 403 }
    );
  }

  const isOwner = employee.role === 'owner' || employee.is_owner === true;
  if (allowedRoles && !isOwner && !allowedRoles.includes(employee.role)) {
    return NextResponse.json(
      { success: false, error: `Access denied. Required role: ${allowedRoles.join(' or ')}` },
      { status: 403 }
    );
  }

  return null;
}

/**
 * Authenticate the current request and return the employee record.
 * Uses local ES256 JWT verification + 5-minute in-memory caching to eliminate
 * redundant ~300ms remote auth.getUser() HTTP round-trips across cold lambdas.
 * @param {Object} options
 * @param {string[]} [options.allowedRoles] - If provided, restricts to these roles
 * @param {boolean} [options.requireActive] - If true (default), requires is_active = true
 * @param {boolean} [options.fresh] - If true, bypasses authCache and re-fetches employee row from DB
 * @returns {{ employee, supabase, userSupabase, error }}
 */
export async function authenticateRequest({ allowedRoles = null, requireActive = true, fresh = false } = {}) {
  let cacheKey = null;
  let authCookies = [];

  try {
    const cookieStore = await cookies();
    const allCookies = cookieStore.getAll();
    authCookies = allCookies.filter(
      (c) =>
        (c.name === 'sb-jospo-auth-token' ||
          c.name.startsWith('sb-jospo-auth-token.') ||
          c.name.includes('auth-token')) &&
        !c.name.includes('code-verifier')
    );
    if (authCookies.length > 0) {
      cacheKey = authCookies.map((c) => `${c.name}:${c.value}`).join('|');
    }
  } catch {
    // cookies() may throw in non-request contexts
  }

  const adminSupabase = createAdminSupabase();

  // Fast-path 1: Server in-memory auth cache hit (0ms) — re-verify JWT exp!
  if (!fresh && cacheKey && authCache.has(cacheKey)) {
    const cached = authCache.get(cacheKey);
    const nowSec = Math.floor(Date.now() / 1000);
    const tokenStillValid = !cached?.exp || cached.exp > nowSec + 5;
    if (cached && cached.expiresAt > Date.now() && tokenStillValid) {
      const { employee } = cached;
      const roleError = authorizeEmployee(employee, { allowedRoles, requireActive });
      if (roleError) {
        return { error: roleError, employee: null, supabase: null, userSupabase: null };
      }
      const db = adminSupabase || (await createServerSupabase());
      return { employee, supabase: db, userSupabase: null, error: null };
    }
    authCache.delete(cacheKey);
  }

  const parsedSession = parseSessionFromAuthCookies(authCookies);
  const hintedUserId = parsedSession?.payload?.sub || null;

  // Fast-path 2: Local ES256 JWT signature verification + parallel/single adminDb employee lookup
  const locallyVerifiedUser = await verifyJwtLocally(parsedSession);
  if (locallyVerifiedUser && adminSupabase) {
    let { data: employee, error: empError } = await adminSupabase
      .from('employees')
      .select('id, name, email, role, plant, is_active, is_owner')
      .eq('id', locallyVerifiedUser.id)
      .single();

    if (empError && (empError.code === 'PGRST204' || empError.code === '42703' || empError.message?.includes('is_owner'))) {
      const fbEmp = await adminSupabase
        .from('employees')
        .select('id, name, email, role, plant, is_active')
        .eq('id', locallyVerifiedUser.id)
        .single();
      employee = fbEmp.data;
      empError = fbEmp.error;
    }

    if (!empError && employee) {
      if (cacheKey) {
        if (authCache.size >= MAX_AUTH_CACHE_SIZE) cleanExpiredCache();
        authCache.set(cacheKey, {
          user: locallyVerifiedUser,
          employee,
          exp: locallyVerifiedUser.exp || null,
          expiresAt: Date.now() + AUTH_CACHE_TTL,
        });
      }
      const roleError = authorizeEmployee(employee, { allowedRoles, requireActive });
      if (roleError) {
        return { error: roleError, employee: null, supabase: null, userSupabase: null };
      }
      return { employee, supabase: adminSupabase, userSupabase: null, error: null };
    }
  }

  // Fallback: Full remote auth.getUser() verification (if token expired/rotated/non-ES256)
  const supabase = await createServerSupabase();
  const db = adminSupabase || supabase;

  const [authRes, hintedEmpRes] = await Promise.all([
    supabase.auth.getUser(),
    hintedUserId
      ? db
          .from('employees')
          .select('id, name, email, role, plant, is_active, is_owner')
          .eq('id', hintedUserId)
          .single()
      : Promise.resolve(null),
  ]);

  const { data: { user }, error: authError } = authRes;

  if (authError || !user) {
    return {
      error: NextResponse.json(
        { success: false, error: 'Authentication required. Please log in.' },
        { status: 401 }
      ),
      employee: null,
      supabase: null,
      userSupabase: null,
    };
  }

  let employee = hintedEmpRes?.data;
  let empError = hintedEmpRes?.error;

  if (!employee || employee.id !== user.id) {
    let fallbackEmpRes = await db
      .from('employees')
      .select('id, name, email, role, plant, is_active, is_owner')
      .eq('id', user.id)
      .single();
    if (
      fallbackEmpRes.error &&
      (fallbackEmpRes.error.code === 'PGRST204' ||
        fallbackEmpRes.error.code === '42703' ||
        fallbackEmpRes.error.message?.includes('is_owner'))
    ) {
      fallbackEmpRes = await db
        .from('employees')
        .select('id, name, email, role, plant, is_active')
        .eq('id', user.id)
        .single();
    }
    employee = fallbackEmpRes.data;
    empError = fallbackEmpRes.error;
  }

  if (empError || !employee) {
    return {
      error: NextResponse.json(
        { success: false, error: 'No employee profile found for this account.' },
        { status: 403 }
      ),
      employee: null,
      supabase: null,
      userSupabase: null,
    };
  }

  if (cacheKey && employee) {
    if (authCache.size >= MAX_AUTH_CACHE_SIZE) cleanExpiredCache();
    authCache.set(cacheKey, {
      user,
      employee,
      exp: parsedSession?.payload?.exp || null,
      expiresAt: Date.now() + AUTH_CACHE_TTL,
    });
  }

  const roleError = authorizeEmployee(employee, { allowedRoles, requireActive });
  if (roleError) {
    return {
      error: roleError,
      employee: null,
      supabase: null,
      userSupabase: null,
    };
  }

  return { employee, supabase: db, userSupabase: supabase, error: null };
}
