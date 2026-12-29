import { validateNextParam } from '@waggle/contracts/next-url';
import { type NextRequest, NextResponse } from 'next/server';

/**
 * Waggle's own web routes only (V3 §3.2). Edge Runtime: no database, no Node crypto, no click-ref or
 * cookie keys. Ref verification and tracking cookies belong to the tenant origin's conversion SDK.
 */
export const config = {
  matcher: ['/((?!v1/|api/|_next/|favicon\\.ico|robots\\.txt|.*\\.(?:svg|png|ico|css|js|txt|woff2)$).*)'],
};

/** Set for downstream handlers, which must skip logging, cookies and sessions when it is present. */
const PREFETCH_HEADER = 'x-waggle-prefetch';
const AUTHENTICATED_ROUTE = /^\/(?:programs|settings)(?:\/|$)/;

export function middleware(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;

  // Checked for prefetches as well: a browser may later show a prefetched page as the real navigation.
  const safeSearch = dropUnsafeNext(search);
  if (safeSearch !== search) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      // A redirect would lose or replay the body, and passing it on would leave the check to every handler.
      return withHeaders(
        NextResponse.json({ error: { code: 'invalid_next_param', message: 'Invalid redirect target.', request_id: null } }, { status: 400 }),
        true,
      );
    }
    const url = request.nextUrl.clone();
    url.search = safeSearch;
    return withHeaders(NextResponse.redirect(url, 302), true);
  }

  const headers = new Headers(request.headers);
  headers.delete(PREFETCH_HEADER); // never trust the client's copy
  if (isPrefetch(request)) headers.set(PREFETCH_HEADER, '1');

  const carriesRef = parameters(search).some(({ name }) => name === 'ref');
  return withHeaders(NextResponse.next({ request: { headers } }), carriesRef || AUTHENTICATED_ROUTE.test(pathname));
}

function withHeaders(response: NextResponse, noStore: boolean): NextResponse {
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  if (noStore) response.headers.set('Cache-Control', 'no-store');
  return response;
}

function isPrefetch({ method, headers }: NextRequest): boolean {
  if (method === 'HEAD' || method === 'OPTIONS') return true;
  const has = (name: string, token: string) => headers.get(name)?.toLowerCase().includes(token) ?? false;
  // A missing Sec-Fetch-* header is not evidence of a prefetch.
  return (
    headers.get('next-router-prefetch') === '1' ||
    has('purpose', 'prefetch') ||
    has('sec-purpose', 'prefetch') ||
    has('x-purpose', 'preview') ||
    has('x-moz', 'prefetch')
  );
}

/** Removes `next` unless there is exactly one and it is a safe same-origin path. */
function dropUnsafeNext(search: string): string {
  const all = parameters(search);
  const next = all.filter(({ name }) => name === 'next');
  if (next.length === 0 || (next.length === 1 && validateNextParam(next[0]?.rawValue).ok)) return search;
  const kept = all.filter(({ name }) => name !== 'next').map(({ raw }) => raw);
  return kept.length > 0 ? `?${kept.join('&')}` : '';
}

/** Splits by hand because URLSearchParams decodes values, and validateNextParam must decode exactly once. */
function parameters(search: string): { raw: string; name: string; rawValue: string }[] {
  return search
    .replace(/^\?/, '')
    .split('&')
    .filter(Boolean)
    .map((raw) => {
      const separator = raw.indexOf('=');
      const rawName = separator === -1 ? raw : raw.slice(0, separator);
      let name = rawName;
      try {
        name = decodeURIComponent(rawName);
      } catch {
        // Keep the undecodable name; it cannot equal a name we look for.
      }
      return { raw, name, rawValue: separator === -1 ? '' : raw.slice(separator + 1) };
    });
}
