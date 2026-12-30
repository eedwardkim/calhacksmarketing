import { ApiError } from './errors';

/**
 * For every request that can change or export something, before any session or database work. The session
 * cookie is SameSite=Lax, which still lets sibling subdomains through, and a POST without a body needs no
 * preflight. A request without either header does not come from a browser.
 */
export function assertSameOrigin(request: Request, appUrl: string): void {
  const site = request.headers.get('sec-fetch-site');
  const origin = request.headers.get('origin');
  // Both are checked: a browser that sends one correctly may still be wrong about the other.
  if ((site !== null && site !== 'same-origin' && site !== 'none') || (origin !== null && origin !== new URL(appUrl).origin)) {
    throw new ApiError(403, 'cross_site_request', 'This request did not come from the app.');
  }
}
