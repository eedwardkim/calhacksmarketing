import { type EventEnvelope, type InlineRef, isNonEmptyUtm, type TouchBoundPayload, type Utm, UtmSchema } from '@waggle/contracts';
import {
  cookieOf, evaluateForStorage, evaluateSlot, isSameClick, isUndecided, loginStateAllowed, NO_PENDING, pendingCookie,
  refContext, slotFromSearch, type VisitorDeps, type VisitorRequest,
} from './carriers';
import type { OriginProgramConfig } from './config';
import { clearCookieHeader } from './cookie';
import { buildEvent, referrerSubjectId, type SubjectDeps, subjectFields } from './events';
import { replaceParameters } from './query';
import type { RefContext } from './refs';
import { mergePendingRefs, type PendingRefs, type Slot, slotsOf } from './slots';

// Turns the pending refs of a visitor who has signed in into touch.bound events (V3 §3.3). Node runtime.

export interface BindingInput {
  /** The origin's own opaque user id, never an email address. */
  originUserId: string;
  request: VisitorRequest;
  /** From the login attempt that has just completed. */
  loginState?: PendingRefs | null;
  /** Read inside the same transaction. */
  optedOut: boolean;
  referrerOriginUserId?: string | null;
  /** The time of this request. */
  occurredAt: Date;
}

export interface BindingDeps<Tx> extends Omit<VisitorDeps, 'now'>, SubjectDeps {
  config: OriginProgramConfig;
  outbox: { append(tx: Tx, event: EventEnvelope): Promise<void> };
}

export interface BindingResult {
  events: EventEnvelope[];
  /** The refs that count now. Without supports_multi_touch they wait here for inlineRefOf. */
  pending: PendingRefs;
  /** Set-Cookie headers for the response. */
  setCookies: string[];
  /** The same URL without the ref that was bound, for a 302 in answer to a GET. */
  redirectTo: string | null;
}

/**
 * Whether an authenticated page request has something to bind. A signed-in visitor who clicks a direct link
 * arrives with the cookie alone, because the landing middleware has already cleaned the URL.
 */
export function needsBinding(request: VisitorRequest, deps: Pick<VisitorDeps, 'config' | 'nodeEnv'>): boolean {
  return new URL(request.url).searchParams.has('ref') || cookieOf(request, deps).value !== null;
}

/**
 * Call it when a login completes, and later for each authenticated page request that needsBinding(), but not
 * for a prefetch. All writes go through `tx`, so a failure rolls them back together with the login. Apply
 * `setCookies` and `redirectTo` only after the commit: a visitor who loses the cookie before the events are
 * safe has lost the refs.
 */
export async function bindPendingRefs<Tx>(tx: Tx, input: BindingInput, deps: BindingDeps<Tx>): Promise<BindingResult> {
  const { request, occurredAt } = input;
  const { config, outbox } = deps;
  const cookie = pendingCookie(request, deps, occurredAt);
  const storing = (pending: PendingRefs) => [cookie.replace(pending)].filter((header) => header !== null);
  if (input.optedOut) return { events: [], pending: NO_PENDING, setCookies: storing(NO_PENDING), redirectTo: null };

  const context = refContext(deps, occurredAt);
  const url = new URL(request.url);
  const fromUrl = slotFromSearch(url.search, occurredAt);
  const candidates = [
    fromUrl,
    ...slotsOf((loginStateAllowed(config) && input.loginState) || NO_PENDING),
    ...slotsOf(cookie.pending),
  ].filter((slot) => slot !== null);
  const pending = mergePendingRefs(candidates, (slot) => evaluateSlot(slot, context));
  // Nothing is written yet, so the refs must stay where they are until the conversion carries one of them.
  if (!config.manifest.supports_multi_touch) return { events: [], pending, setCookies: [], redirectTo: null };

  const touches = [...refTouches(pending, context), ...utmTouches(url, occurredAt)];
  const referrer_subject_id = referrerSubjectId(deps, input.referrerOriginUserId);
  const events = touches.map((touch) => {
    const payload = { ...subjectFields(deps, input.originUserId), ...touch, touch_class: 'click', referrer_subject_id } as const;
    return buildEvent('touch.bound', payload, occurredAt, 'origin_measured');
  });
  for (const event of events) await outbox.append(tx, event);

  // A later visit can still bind these, once this process has a fresh registry snapshot.
  const undecided = candidates.filter((slot) => isUndecided(evaluateSlot(slot, context)));
  if (undecided.length > 0) deps.onWarning?.('snapshot_too_old');
  const isUrlBound = fromUrl !== null && slotsOf(pending).some((slot) => isSameClick(slot, fromUrl));
  return {
    events,
    pending,
    setCookies: storing(mergePendingRefs(undecided, (slot) => evaluateForStorage(slot, context))),
    redirectTo: isUrlBound ? replaceParameters(url, ['ref', 'via']) : null,
  };
}

/** `touch_class` is not part of it: core alone knows whether another person has used the same click. */
type Touch = Omit<
  TouchBoundPayload,
  'identity_namespace' | 'external_subject_id' | 'hmac_key_version' | 'referrer_subject_id' | 'touch_class'
>;

function refTouches(pending: PendingRefs, context: RefContext): Touch[] {
  return slotsOf(pending).flatMap((slot) => {
    const decision = evaluateSlot(slot, context);
    if (!decision.accepted) return [];
    return [{
      ref: slot.ref,
      click_id: decision.clickId,
      via: slot.via,
      arrived_at: slot.arrived_at,
      carried_by: slot.carried_by,
      ref_integrity: decision.integrity,
      registry_status: decision.registryStatus,
      is_nurture: decision.isNurture,
    }];
  });
}

/** A hand-built link: UTM parameters without any ref. Core reports it as an unregistered link. */
function utmTouches(url: URL, arrivedAt: Date): Touch[] {
  const utm = url.searchParams.has('ref') ? {} : utmOf(url.searchParams);
  if (!isNonEmptyUtm(utm)) return [];
  return [{
    ref: null,
    click_id: null,
    via: null,
    arrived_at: arrivedAt.toISOString(),
    carried_by: 'url',
    ref_integrity: 'utm_only',
    registry_status: 'unverified',
    is_nurture: false,
    utm,
  }];
}

/** Checks each value on its own. One address in a badly built link must not cost the valid values next to it. */
function utmOf(parameters: URLSearchParams): Utm {
  return Object.fromEntries(
    (['source', 'medium', 'campaign', 'content', 'term'] as const).flatMap((name) => {
      const parsed = UtmSchema.safeParse({ [name]: parameters.get(`utm_${name}`) ?? undefined });
      return parsed.success ? Object.entries(parsed.data) : [];
    }),
  );
}

/**
 * `inline_ref` of stage.entered, for programs without supports_multi_touch. There is room for one ref, so the
 * latest one goes and nurture only fills in. Clear the cookie with clearOnSignOut after the commit.
 */
export function inlineRefOf(pending: PendingRefs): InlineRef | null {
  const slot: Slot | null = pending.last_acq ?? pending.nurture_last;
  return slot && { ref: slot.ref, via: slot.via, arrived_at: slot.arrived_at };
}

/** The Set-Cookie header that forgets all pending refs: on sign-out, opt-out and account deletion. */
export function clearOnSignOut(request: VisitorRequest, deps: Pick<VisitorDeps, 'config' | 'nodeEnv'>): string {
  return clearCookieHeader(cookieOf(request, deps).target);
}
