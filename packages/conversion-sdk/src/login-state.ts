import {
  carriedBy, evaluateForStorage, loginStateAllowed, NO_PENDING, pendingCookie, refContext, slotFromSearch,
  type VisitorDeps, type VisitorRequest,
} from './carriers';
import { safeNext } from './query';
import { mergePendingRefs, type PendingRefs, PendingRefsSchema, slotsOf } from './slots';

// Login state of V3 §3.3. The record of a login attempt lives on the server, so it survives a magic link that
// opens in another browser and a cross-site form_post, which arrives without the SameSite=Lax cookie.

export interface LoginStateInput {
  /** The page or request that starts the login, with the visitor's own headers. */
  request: VisitorRequest;
  /** What an earlier step of the same login attempt captured. */
  loginState?: PendingRefs | null;
}

/**
 * Collects the pending refs at login start. Store the result as JSON in the login attempt, never in a URL,
 * and hand it to bindPendingRefs when the login completes.
 */
export function capturePendingRefs({ request, loginState }: LoginStateInput, deps: VisitorDeps): PendingRefs {
  if (!loginStateAllowed(deps.config)) return NO_PENDING;
  const now = deps.now();
  const context = refContext(deps, now);
  const url = new URL(request.url);
  const next = safeNext(url.search);
  const candidates = [
    slotFromSearch(url.search, now),
    next === null ? null : slotFromSearch(new URL(next, url.origin).search, now),
    ...slotsOf(pendingCookie(request, deps, now).pending),
    ...slotsOf(loginState ?? NO_PENDING),
  ].filter((slot) => slot !== null);
  return carriedBy(mergePendingRefs(candidates, (slot) => evaluateForStorage(slot, context)), 'login_state');
}

/** Reads back what capturePendingRefs returned, after JSON.parse. Null when it is anything else. */
export function parseLoginState(json: unknown): PendingRefs | null {
  const parsed = PendingRefsSchema.safeParse(json);
  return parsed.success ? carriedBy(parsed.data, 'login_state') : null;
}
