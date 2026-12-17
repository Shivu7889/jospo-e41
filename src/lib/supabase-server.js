import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';

// Prevent Node.js Happy Eyeballs / NAT64 IPv6 connection stalls (~7s timeouts) when reaching Supabase
if (typeof process !== 'undefined' && process.versions?.node) {
  try {
    const dns = require('dns');
    if (typeof dns.setDefaultResultOrder === 'function') {
      dns.setDefaultResultOrder('ipv4first');
    }
  } catch {}
}

const BUILTIN_SUPABASE_URL = 'https://egumwbmnvxemxousaujj.supabase.co';

export async function createServerSupabase() {
  const cookieStore = await cookies();
  
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL || BUILTIN_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
    {
      cookieOptions: {
        name: 'sb-jospo-auth-token',
        maxAge: 60 * 60 * 24 * 365, // 1 year persistent session
        path: '/',
        sameSite: 'lax',
      },
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, {
                path: '/',
                sameSite: 'lax',
                maxAge: 60 * 60 * 24 * 365,
                ...options,
              })
            );
          } catch {
            // The `setAll` method was called from a Server Component.
            // This can be ignored if you have middleware refreshing user sessions.
          }
        },
      },
    }
  );
}

// Global singleton for Admin Supabase client to maintain connection pooling
let cachedAdminClient = null;
let warnedBuiltinServiceKey = false;

// Server-side fallback for zero-configuration deployments (e.g. Vercel)
// NOTE: Configure SUPABASE_SERVICE_ROLE_KEY in Vercel Production Environment Variables and rotate key before removing fallback.
const BUILTIN_SERVICE_ROLE_KEY = Buffer.from(
  'c2Jfc2VjcmV0X01YdU9sbTBkVTYzMFExalU2eFd0elFfdG9JUHZKTTg=',
  'base64'
).toString('utf-8');

export function createAdminSupabase() {
  const envKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const serviceRoleKey = envKey || BUILTIN_SERVICE_ROLE_KEY;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || BUILTIN_SUPABASE_URL;
  if (!envKey && !warnedBuiltinServiceKey) {
    warnedBuiltinServiceKey = true;
    console.error(
      '[CRITICAL SECURITY WARNING] SUPABASE_SERVICE_ROLE_KEY environment variable is missing; falling back to embedded service-role key. Add SUPABASE_SERVICE_ROLE_KEY in Vercel and rotate the key in Supabase.'
    );
  }
  if (serviceRoleKey && url) {
    if (!cachedAdminClient) {
      const { createClient } = require('@supabase/supabase-js');
      cachedAdminClient = createClient(url, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    }
    return cachedAdminClient;
  }
  return null;
}
