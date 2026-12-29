import type { ApiErrorDto, TrafficClassifierPort } from '@waggle/contracts';
import {
  evaluateForStorage, evaluateSlot, isSameClick, pendingCookie, refContext, slotFromSearch, type VisitorDeps,
} from './carriers';
import { queryParameters, replaceParameters, safeNext } from './query';
import { mergePendingRefs, slotsOf } from './slots';
import { classifyRequest } from './traffic';

// Landing middleware of the tenant origin (V3 §3.2, §3.3). It runs on the Edge Runtime, sees no user and
// records nothing: binding belongs to the Node runtime, arrivals to /r/ and the edge.

/**
 * Everything but `/v1/*`, `/api/*`, `/_next/*` and `/favicon.ico`. Next.js runs the middleware before its
 * rewrites, so the wire API has to be excluded here.
 *
 * In a Next.js 15 app, `middleware.ts` looks like this. Next.js reads the matcher at build time and accepts
 * only a literal, so copy this value instead of importing it. `missing` is needed because Next.js hides the
 * `Next-Router-Prefetch` header from the middleware; all other prefetch signals are handled here.
 *
 * ```ts
 * const landing = createLandingMiddleware(deps);
 *
 * export async function middleware(request: NextRequest) {
 *   const decision = await landing(request);
 *   if (decision.kind === 'respond') return decision.response;
 *   const response = NextResponse.next();
 *   decision.headers.forEach((value, name) => response.headers.append(name, value));
 *   return response;
 * }
 *
 * export const config = {
 *   matcher: [{
 *     source: '/((?!v1/|api/|_next/|favicon\\.ico$).*)',
 *     missing: [{ type: 'header', key: 'next-router-prefetch' }],
 *   }],
 * };
 * ```
 */
export const LANDING_MATCHER = '/((?!v1/|api/|_next/|favicon\\.ico$).*)';

export interface LandingDeps extends VisitorDeps {
  classifier: TrafficClassifierPort;
}

export type LandingDecision =
  | { kind: 'respond'; response: Response }
  /** Append `headers` to the response of the app. */
  | { kind: 'continue'; headers: Headers };

export function createLandingMiddleware(deps: LandingDeps): (request: Request) => Promise<LandingDecision> {
  return async (request) => {
    const url = new URL(request.url);
    const names = queryParameters(url.search).map(({ name }) => name);
    const canRedirect = request.method === 'GET' || request.method === 'HEAD';

    // Checked for prefetches as well: a browser may later show a prefetched page as the real navigation.
    if (names.includes('next') && safeNext(url.search) === null) {
      return { kind: 'respond', response: canRedirect ? redirect(replaceParameters(url, ['next'])) : refuseNext() };
    }

    const headers = new Headers();
    if (names.includes('ref')) keepPrivate(headers);
    if (classifyRequest(deps.classifier, request).isPrefetch) return { kind: 'continue', headers };

    const now = deps.now();
    const context = refContext(deps, now);
    const cookie = pendingCookie(request, deps, now);
    const stored = slotsOf(cookie.pending);
    const incoming = slotFromSearch(url.search, now);
    const accepted = incoming !== null && evaluateSlot(incoming, context).accepted ? incoming : null;

    // Storing the survivors also drops refs that expired or were retired since the last visit.
    const candidates = accepted ? [...stored, accepted] : stored;
    const setCookie = cookie.update(mergePendingRefs(candidates, (slot) => evaluateForStorage(slot, context)));
    if (setCookie !== null) {
      headers.append('Set-Cookie', setCookie);
      keepPrivate(headers); // a shared cache must not hand one visitor's cookie to the next
    }

    // Only a browser that has proved it returns the cookie loses the ref from the URL. A refused ref is never
    // stripped, as it would come back with the next click on the same link and redirect for nothing.
    if (accepted && canRedirect && stored.some((slot) => isSameClick(slot, accepted))) {
      return { kind: 'respond', response: redirect(replaceParameters(url, ['ref', 'via']), headers) };
    }
    return { kind: 'continue', headers };
  };
}

function keepPrivate(headers: Headers): void {
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Cache-Control', 'no-store');
}

function redirect(location: string, headers = new Headers()): Response {
  keepPrivate(headers);
  headers.set('Location', location);
  return new Response(null, { status: 302, headers });
}

/** A redirect would lose or replay the body, and passing it on would leave the check to every handler. */
function refuseNext(): Response {
  const body: ApiErrorDto = { error: { code: 'invalid_next_param', message: 'Invalid redirect target.', request_id: null } };
  const headers = new Headers({ 'X-Content-Type-Options': 'nosniff' });
  keepPrivate(headers);
  return Response.json(body, { status: 400, headers });
}
