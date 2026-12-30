import { COOKIE_TTL_S, decodeSignedRef, type HmacKeyring, type NodeEnv } from '@waggle/contracts';
import type { OriginProgramConfig } from './config';
import {
  clearCookieHeader, cookieAllowed, type CookieTarget, cookieTarget, openCookie, readCookie, sealCookie, sendsGpc, setCookieHeader,
} from './cookie';
import { canonicalRef, evaluateRef, type RefContext, type RefDecision } from './refs';
import type { RegistryView } from './registry-client';
import { hasPending, type PendingRefs, type Slot, type SlotVerdict } from './slots';

// The three carriers of pending refs (V3 §3.3): the URL, the login state and the first-party cookie.

/** Any Request qualifies. `{ url, headers }` serves code that has no Request, such as a server component. */
export type VisitorRequest = Pick<Request, 'url' | 'headers'>;

/** Static codes for the origin's monitoring. They never carry a ref, a cookie or an address. */
export type VisitorWarning = 'snapshot_too_old' | 'mint_failed' | 'cookie_seal_failed' | 'login_state_failed';

export interface VisitorDeps {
  config: OriginProgramConfig;
  /** Must not block or fetch: `() => registryClient.current()`. */
  registry: () => RegistryView | null;
  /** CLICK_REF_ORIGIN_KEYS_JSON[org] */
  originKeys: HmacKeyring | undefined;
  /** COOKIE_HMAC_KEYS_JSON[org][program]. Without it no cookie is read or set. */
  cookieKeys: HmacKeyring | undefined;
  nodeEnv: NodeEnv;
  /** Affirmative consent to the cookie. It only matters while cookie_mode is `consent_gated`. */
  hasConsent: (request: VisitorRequest) => boolean;
  /** True for a signed-in user who opted out of source linking and must not get a cookie (V3 §3.3). */
  isOptedOut?: (request: VisitorRequest) => boolean;
  now: () => Date;
  onWarning?: (warning: VisitorWarning) => void;
}

export const NO_PENDING: Readonly<PendingRefs> = Object.freeze({ first: null, last_acq: null, nurture_last: null });

/** One registry view for the whole request, so that a refresh in between cannot split its decisions. */
export function refContext(deps: Pick<VisitorDeps, 'config' | 'registry' | 'originKeys'>, now: Date): RefContext {
  return { config: deps.config, registry: deps.registry(), originKeys: deps.originKeys, now };
}

export function evaluateSlot(slot: Slot, context: RefContext): RefDecision {
  const arrivedAt = new Date(slot.arrived_at);
  // Every rewrite of the cookie renews its Max-Age, and a bare ref has no expiry of its own.
  if (context.now.getTime() - arrivedAt.getTime() > COOKIE_TTL_S * 1000) {
    return { accepted: false, reason: 'expired', registryStatus: 'expired' };
  }
  return evaluateRef(slot.ref, context, arrivedAt);
}

/** True when only a fresh registry snapshot is missing. That says nothing against the ref itself. */
export function isUndecided(decision: RefDecision): boolean {
  return !decision.accepted && decision.reason === 'snapshot_too_old';
}

/**
 * For keeping a ref, never for counting it. A process that has just started holds no snapshot yet, and that
 * must not erase what visitors carry. Binding evaluates every ref again.
 */
export function evaluateForStorage(slot: Slot, context: RefContext): SlotVerdict {
  const decision = evaluateSlot(slot, context);
  if (!isUndecided(decision)) return decision;
  const signed = decodeSignedRef(slot.ref);
  return { accepted: true, ref: slot.ref, isNurture: signed.ok && signed.isNurture };
}

/** The ref and relay in a query string, or null when there is no well-formed ref. */
export function slotFromSearch(search: string, now: Date): Slot | null {
  const parameters = new URLSearchParams(search);
  const ref = canonicalRef(parameters.get('ref') ?? '');
  if (ref === null) return null;
  return { ref, via: canonicalRef(parameters.get('via') ?? ''), arrived_at: now.toISOString(), carried_by: 'url' };
}

export function isSameClick(a: Slot, b: Slot): boolean {
  return a.ref === b.ref && a.via === b.via;
}

export function carriedBy(pending: PendingRefs, carrier: Slot['carried_by']): PendingRefs {
  const relabel = (slot: Slot | null) => slot && { ...slot, carried_by: carrier };
  return { first: relabel(pending.first), last_acq: relabel(pending.last_acq), nurture_last: relabel(pending.nurture_last) };
}

/** Whether refs may travel through the login attempt (V3 §3.3). */
export function loginStateAllowed({ manifest, privacyMode }: OriginProgramConfig): boolean {
  return manifest.supports_login_state_carry && privacyMode !== 'M0' && manifest.audience_age_policy !== 'under_18_forced_m0';
}

export interface PendingCookie {
  /** What the browser sent. Empty without a cookie, with an unreadable one, and when it may not have one. */
  pending: PendingRefs;
  /** The Set-Cookie header after which the browser holds exactly `next`, or null when it already does. */
  update(next: PendingRefs): string | null;
  /**
   * Like update(), but it also overrides a cookie that the landing middleware may have added to this very
   * response, which the request cannot show. Null only for a visitor who neither has nor may get a cookie.
   */
  replace(next: PendingRefs): string | null;
}

export function pendingCookie(request: VisitorRequest, deps: Omit<VisitorDeps, 'now'>, now: Date): PendingCookie {
  const { config, cookieKeys } = deps;
  const { target, value } = cookieOf(request, deps);
  const visitor = { gpc: sendsGpc(request.headers), consent: deps.hasConsent(request) };
  const allowed = cookieAllowed(config, visitor) && cookieKeys !== undefined && !deps.isOptedOut?.(request);
  const opened = allowed && value !== null ? openCookie(value, config, cookieKeys, now) : null;
  const pending = carriedBy(opened ?? NO_PENDING, 'cookie');
  const clear = clearCookieHeader(target);

  function seal(next: PendingRefs, keys: HmacKeyring): string | null {
    try {
      return setCookieHeader(sealCookie(next, config, keys, now), target);
    } catch {
      // An unusable key costs attribution. It must not take down the page or the login around this call.
      deps.onWarning?.('cookie_seal_failed');
      return null;
    }
  }

  return {
    pending,
    update(next) {
      if (!allowed || !hasPending(next)) return value === null ? null : clear;
      return opened && isSamePending(next, pending) ? null : seal(next, cookieKeys);
    },
    replace(next) {
      if (!allowed) return value === null ? null : clear;
      return (hasPending(next) && seal(next, cookieKeys)) || clear;
    },
  };
}

export function cookieOf(request: VisitorRequest, { config, nodeEnv }: Pick<VisitorDeps, 'config' | 'nodeEnv'>): { target: CookieTarget; value: string | null } {
  const target = cookieTarget(config, { nodeEnv, hostname: new URL(request.url).hostname });
  return { target, value: readCookie(request.headers.get('Cookie'), target.name) };
}

function isSamePending(a: PendingRefs, b: PendingRefs): boolean {
  return (['first', 'last_acq', 'nurture_last'] as const).every((role) => {
    const [left, right] = [a[role], b[role]];
    return left === null || right === null ? left === right : isSameClick(left, right) && left.arrived_at === right.arrived_at;
  });
}
