import { NextResponse } from 'next/server';

function decodeBase64UrlToString(input) {
  let str = input.replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4 !== 0) str += '=';
  const binary = atob(str);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function hasValidSessionCookie(allCookies) {
  const authCookies = allCookies.filter(
    (c) =>
      (c.name === 'sb-jospo-auth-token' ||
        c.name.startsWith('sb-jospo-auth-token.') ||
        c.name.includes('auth-token')) &&
      !c.name.includes('code-verifier')
  );
  if (authCookies.length === 0) return false;

  const groups = new Map();
  for (const c of authCookies) {
    const match = c.name.match(/^(.*)\.(\d+)$/);
    const base = match ? match[1] : c.name;
    const idx = match ? Number(match[2]) : -1;
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base).push({ idx, value: c.value });
  }

  const nowSec = Math.floor(Date.now() / 1000);
  for (const chunks of groups.values()) {
    chunks.sort((a, b) => a.idx - b.idx);
    let raw = chunks.map((x) => x.value).join('');
    try {
      raw = decodeURIComponent(raw);
    } catch {}
    if (raw.startsWith('base64-')) {
      try {
        raw = decodeBase64UrlToString(raw.slice(7));
      } catch {
        continue;
      }
    }

    let token = null;
    let hasRefreshToken = false;
    try {
      const parsed = JSON.parse(raw);
      token = Array.isArray(parsed)
        ? parsed[0]
        : (parsed?.access_token || parsed?.currentSession?.access_token || null);
      const refreshToken = Array.isArray(parsed)
        ? parsed[1]
        : (parsed?.refresh_token || parsed?.currentSession?.refresh_token || null);
      hasRefreshToken = typeof refreshToken === 'string' && refreshToken.length >= 6;
    } catch {
      if (typeof raw === 'string' && raw.split('.').length === 3) {
        token = raw;
      }
    }

    if (typeof token !== 'string') continue;
    const parts = token.split('.');
    if (parts.length !== 3) continue;
    try {
      const payload = JSON.parse(decodeBase64UrlToString(parts[1]));
      if (typeof payload?.sub !== 'string' || payload.sub.length < 10) continue;
      if (typeof payload?.exp !== 'number') continue;
      if (payload.exp > nowSec || (hasRefreshToken && payload.exp > nowSec - 30 * 86400)) {
        return true;
      }
    } catch {
      continue;
    }
  }
  return false;
}

function attachSecurityHeaders(response) {
  response.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  return response;
}

export async function middleware(request) {
  const { pathname } = request.nextUrl;

  // 1. FAST PATH: API routes handle their own auth & role validation via authenticateRequest()
  // Bypassing middleware remote getUser() saves 300-600ms network round-trip on EVERY API call!
  if (pathname.startsWith('/api')) {
    const res = attachSecurityHeaders(NextResponse.next({ request }));
    res.headers.set('Cache-Control', 'no-store, private, max-age=0');
    res.headers.set('Pragma', 'no-cache');
    if (pathname === '/api/raw-materials/bill') {
      res.headers.set('X-Frame-Options', 'SAMEORIGIN');
    }
    return res;
  }

  // 2. FAST COOKIE CHECK: Verify structured Supabase session cookie without remote round-trips
  const hasAuthCookie = hasValidSessionCookie(request.cookies.getAll());

  // 3. If user has NO auth cookie and is trying to access a protected page:
  // Redirect to /login immediately without any remote network call (saves ~500ms)
  if (!hasAuthCookie && !pathname.startsWith('/login')) {
    const returnUrl = pathname + request.nextUrl.search;
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    if (returnUrl && returnUrl !== '/') {
      url.searchParams.set('next', returnUrl);
    }
    return attachSecurityHeaders(NextResponse.redirect(url));
  }

  // 4. Return immediately for authenticated users or /login
  // Client-side AppShell and server-side authenticateRequest() perform full JWT verification
  return attachSecurityHeaders(NextResponse.next({ request }));
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|robots\\.txt|manifest\\.json|sw\\.js|.*\\.(?:svg|png|jpg|jpeg|gif|webp|zip|pdf|html|css|js|woff2?|webmanifest)$).*)',
  ],
};
