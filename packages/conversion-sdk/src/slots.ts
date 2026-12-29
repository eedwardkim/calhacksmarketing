import { CarriedBySchema, Iso8601UtcSchema } from '@waggle/contracts';
import { z } from 'zod';
import { canonicalRef } from './refs';

// Pending refs of V3 §3.3, as carried by the cookie and the login state until the visitor signs in.

// Canonical refs only. It keeps free text out of the cookie and bounds the size of the envelope.
const CanonicalRefSchema = z.string().refine((ref) => canonicalRef(ref) === ref, { message: 'not_a_canonical_ref' });

export const SlotSchema = z.strictObject({
  ref: CanonicalRefSchema,
  via: CanonicalRefSchema.nullable(),
  arrived_at: Iso8601UtcSchema,
  carried_by: CarriedBySchema.exclude(['inline_conversion']),
});
export type Slot = z.infer<typeof SlotSchema>;

export const PendingRefsSchema = z.strictObject({
  first: SlotSchema.nullable(),
  last_acq: SlotSchema.nullable(),
  nurture_last: SlotSchema.nullable(),
});
export type PendingRefs = z.infer<typeof PendingRefsSchema>;

/** The slots without repeats: a single click fills both `first` and one of the other two. */
export function slotsOf({ first, last_acq, nurture_last }: PendingRefs): Slot[] {
  return distinct([first, last_acq, nurture_last].filter((slot) => slot !== null));
}

export function hasPending(pending: PendingRefs): boolean {
  return slotsOf(pending).length > 0;
}

/** What the merge needs to know about a ref. Every RefDecision is one. */
export type SlotVerdict = { accepted: true; ref: string; isNurture: boolean } | { accepted: false };

/**
 * Merge precedence of V3 §3.3 over URL, login state and cookie. The order of `candidates` does not matter.
 * `evaluate` runs on every slot again, because a ref accepted earlier may have expired or been retired.
 */
export function mergePendingRefs(candidates: Iterable<Slot>, evaluate: (slot: Slot) => SlotVerdict): PendingRefs {
  const accepted: { slot: Slot; isNurture: boolean }[] = [];
  for (const slot of candidates) {
    const decision = evaluate(slot);
    if (decision.accepted) accepted.push({ slot: { ...slot, ref: decision.ref }, isNurture: decision.isNurture });
  }
  const nurture = new Set(accepted.filter(({ isNurture }) => isNurture).map(({ slot }) => slot.ref));
  const slots = distinct(accepted.map(({ slot }) => slot).sort(byArrival));
  return {
    first: slots[0] ?? null,
    last_acq: slots.findLast(({ ref }) => !nurture.has(ref)) ?? null,
    nurture_last: slots.findLast(({ ref }) => nurture.has(ref)) ?? null,
  };
}

/** Keeps the first slot per ref and relay. */
function distinct(slots: Slot[]): Slot[] {
  const seen = new Map<string, Slot>();
  for (const slot of slots) {
    const key = `${slot.ref} ${slot.via ?? ''}`;
    if (!seen.has(key)) seen.set(key, slot);
  }
  return [...seen.values()];
}

/** Total order, so that equal arrival times never depend on where a slot was read from. */
function byArrival(a: Slot, b: Slot): number {
  return Date.parse(a.arrived_at) - Date.parse(b.arrived_at) || compareText(tieBreaker(a), tieBreaker(b));
}

function tieBreaker({ ref, via, carried_by, arrived_at }: Slot): string {
  return [ref, via ?? '', carried_by, arrived_at].join(' ');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : Number(a > b);
}
