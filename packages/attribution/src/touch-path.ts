import { DUP_HOP_WINDOW_S } from '@waggle/contracts/constants';
import type { AttributionInput, AttributionTouch } from '@waggle/contracts/domain';
import { toEpochMicros } from './instant';

const DUP_HOP_WINDOW_MICROS = BigInt(DUP_HOP_WINDOW_S) * 1_000_000n;

export interface TimedTouch {
  touch: AttributionTouch;
  /** Microseconds since the Unix epoch. */
  arrivedAt: bigint;
}

/** What one conversion can credit (V3 §6). Both lists are sorted by (arrived_at, id). */
export interface TouchPath {
  /** E: the tracked touches in the window. */
  tracked: readonly TimedTouch[];
  /** N: E without duplicate hops and nurture touches. */
  nonNurture: readonly TimedTouch[];
  /** The latest utm_only touch in the window. It counts only when E is empty. */
  utmFallback: TimedTouch | undefined;
}

/** Applies the integrity filter and sorts each subject's touches by (arrived_at, id). */
export function groupTouchesBySubject(
  touches: readonly AttributionTouch[],
  integrityFilter: AttributionInput['integrity_filter'],
): Map<string, TimedTouch[]> {
  const bySubject = new Map<string, TimedTouch[]>();
  for (const touch of touches) {
    if (integrityFilter === 'signed_only' && !isSigned(touch)) continue;
    const timed = { touch, arrivedAt: toEpochMicros(touch.arrived_at) };
    const group = bySubject.get(touch.subject_id);
    if (group) group.push(timed);
    else bySubject.set(touch.subject_id, [timed]);
  }
  for (const group of bySubject.values()) group.sort(byArrivalThenId);
  return bySubject;
}

/** Both ends of the window are inclusive; a touch after the conversion never earns credit. */
export function resolveTouchPath(sorted: readonly TimedTouch[], enteredAt: bigint, windowMicros: bigint): TouchPath {
  const inWindow = sorted.filter(({ arrivedAt }) => arrivedAt >= enteredAt - windowMicros && arrivedAt <= enteredAt);
  const tracked = inWindow.filter(({ touch }) => isTracked(touch));
  return {
    tracked,
    nonNurture: withoutDuplicateHops(tracked).filter(({ touch }) => !touch.is_nurture),
    utmFallback: inWindow.findLast(({ touch }) => touch.touch_type === 'utm_only'),
  };
}

export function isSigned(touch: AttributionTouch): boolean {
  return touch.ref_integrity === 'signed_click' || touch.ref_integrity === 'origin_signed';
}

function isTracked(touch: AttributionTouch): boolean {
  if (touch.touch_type === 'utm_only') return false;
  if (touch.registry_status !== 'verified' && touch.registry_status !== 'unverified') return false;
  // A relay without a valid parent still earns credit, as relay_origin_unknown.
  return touch.touch_type === 'relay' || touch.credit_target !== null;
}

/**
 * One physical click can arrive twice, signed and bare, in either order. The signed touch stands for
 * both (V3 §3.4).
 */
function withoutDuplicateHops(tracked: readonly TimedTouch[]): TimedTouch[] {
  const signed = tracked.filter(({ touch }) => isSigned(touch) && touch.placement_ref_id !== null);
  return tracked.filter(
    ({ touch, arrivedAt }) =>
      touch.ref_integrity !== 'registry_bare' ||
      !signed.some(
        (other) =>
          other.touch.placement_ref_id === touch.placement_ref_id &&
          arrivedAt - other.arrivedAt <= DUP_HOP_WINDOW_MICROS &&
          other.arrivedAt - arrivedAt <= DUP_HOP_WINDOW_MICROS,
      ),
  );
}

function byArrivalThenId(a: TimedTouch, b: TimedTouch): number {
  if (a.arrivedAt !== b.arrivedAt) return a.arrivedAt < b.arrivedAt ? -1 : 1;
  if (a.touch.id === b.touch.id) return 0;
  return a.touch.id < b.touch.id ? -1 : 1;
}
