import { createServerSupabase, createAdminSupabase } from './supabase-server';
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';

// Server-side in-memory auth cache (TTL: 5 minutes; invalidated on admin user mutations)
const authCache = new Map();
const AUTH_CACHE_TTL = 5 * 60 * 1000;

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
}

/**
 * Decode JWT payload `sub` (user ID) from Supabase SSR auth cookies locally in 0ms
 * so we can parallelize auth.getUser() with the employees DB lookup on cache miss.
 * Never trusted on its own — auth.getUser() always validates the token.
 */
function extractUserIdFromAuthCookies(authCookies) {
  try {
    if (!authCookies || authCookies.length === 0) return null;
    // Sort chunked cookies (.0, .1, ...) in order and concatenate values
    const sorted = [...authCookies].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    let rawValue = sorted.map((c) => c.value).join('');
    if (!rawValue) return null;

    if (rawValue.startsWith('base64-')) {
      rawValue = Buffer.from(rawValue.slice(7), 'base64url').toString('utf-8');
    } else if (rawValue.startsWith('%7B') || rawValue.startsWith('%5B')) {
      rawValue = decodeURIComponent(rawValue);
    }

    const parsed = JSON.parse(rawValue);
    const token = parsed?.access_token || (Array.isArray(parsed) ? parsed[0] : null);
    if (typeof token !== 'string') return parsed?.user?.id || null;

    const parts = token.split('.');
    if (parts.length !== 3) return parsed?.user?.id || null;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
    return payload?.sub || parsed?.user?.id || null;
  } catch {
    return null;
  }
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
 * Uses high-speed in-memory caching and parallelized lookups on cache miss.
 * @param {Object} options
 * @param {string[]} [options.allowedRoles] - If provided, restricts to these roles
 * @param {boolean} [options.requireActive] - If true (default), requires is_active = true
 * @returns {{ employee, supabase, userSupabase, error }}
 */
export async function authenticateRequest({ allowedRoles = null, requireActive = true } = {}) {
  let cacheKey = null;
  let authCookies = [];

  try {
    const cookieStore = await cookies();
    const allCookies = cookieStore.getAll();
    authCookies = allCookies.filter((c) => c.name.includes('auth-token') || c.name.includes('sb-'));
    if (authCookies.length > 0) {
      cacheKey = authCookies.map((c) => `${c.name}:${c.value}`).join('|');
    }
  } catch {
    // cookies() may throw in non-request contexts
  }

  const adminSupabase = createAdminSupabase();

  // Fast-path: Check server in-memory auth cache BEFORE allocating SSR client (0ms)
  if (cacheKey && authCache.has(cacheKey)) {
    const cached = authCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      const { employee } = cached;
      const roleError = authorizeEmployee(employee, { allowedRoles, requireActive });
      if (roleError) {
        return { error: roleError, employee: null, supabase: adminSupabase, userSupabase: null };
      }
      const db = adminSupabase || (await createServerSupabase());
      return { employee, supabase: db, userSupabase: null, error: null };
    }
    authCache.delete(cacheKey);
  }

  const supabase = await createServerSupabase();
  const db = adminSupabase || supabase;
  const hintedUserId = extractUserIdFromAuthCookies(authCookies);

  // Cache miss: verify user session & prefetch employee profile in parallel when JWT sub is known
  const [authRes, hintedEmpRes] = await Promise.all([
    supabase.auth.getUser(),
    hintedUserId
      ? db
          .from('employees')
          .select('id, name, email, role, plant, is_active')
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
      supabase,
      userSupabase: supabase,
    };
  }

  let employee = hintedEmpRes?.data;
  let empError = hintedEmpRes?.error;

  if (!employee || employee.id !== user.id) {
    const fallbackEmpRes = await db
      .from('employees')
      .select('id, name, email, role, plant, is_active')
      .eq('id', user.id)
      .single();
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
      supabase,
      userSupabase: supabase,
    };
  }

  // Cache verified employee profile for 5 minutes
  if (cacheKey && employee) {
    if (authCache.size > 200) cleanExpiredCache();
    authCache.set(cacheKey, {
      user,
      employee,
      expiresAt: Date.now() + AUTH_CACHE_TTL,
    });
  }

  const roleError = authorizeEmployee(employee, { allowedRoles, requireActive });
  if (roleError) {
    return {
      error: roleError,
      employee: null,
      supabase,
      userSupabase: supabase,
    };
  }

  return { employee, supabase: db, userSupabase: supabase, error: null };
}
