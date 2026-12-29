import { computeCheckChar } from '@waggle/contracts';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import vectors from '../../../infra/fixtures/golden/ref-vectors.json';
import type { RefDecision } from './refs';
import { hasPending, mergePendingRefs, type PendingRefs, PendingRefsSchema, type Slot, SlotSchema, slotsOf } from './slots';

const [ACQ_A, ACQ_B, NURTURE_A, NURTURE_B, DEAD] = ['AAAAAA', 'BBBBBB', 'CCCCCC', 'DDDDDD', 'EEEEEE'].map(
  (ref6) => ref6 + computeCheckChar(ref6),
) as [string, string, string, string, string];

function slot(ref: string, day: number, overrides: Partial<Slot> = {}): Slot {
  return { ref, via: null, arrived_at: `2026-03-${String(day).padStart(2, '0')}T00:00:00.000Z`, carried_by: 'url', ...overrides };
}

function evaluate({ ref }: Slot): RefDecision {
  if (ref === DEAD) return { accepted: false, reason: 'retired', registryStatus: 'retired' };
  return {
    accepted: true, ref, ref7: ref, clickId: null, isNurture: ref === NURTURE_A || ref === NURTURE_B,
    integrity: 'registry_bare', registryStatus: 'verified', placementRefId: null,
  };
}

const EMPTY: PendingRefs = { first: null, last_acq: null, nurture_last: null };

describe('mergePendingRefs', () => {
  it('picks the earliest, the latest non-nurture and the latest nurture ref', () => {
    const [a, b, n1, n2] = [slot(ACQ_A, 2), slot(ACQ_B, 3), slot(NURTURE_A, 4), slot(NURTURE_B, 5)];
    expect(mergePendingRefs([n2, b, a, n1], evaluate)).toEqual({ first: a, last_acq: b, nurture_last: n2 });
  });

  it('lets a nurture ref be first without ever becoming last_acq', () => {
    const nurture = slot(NURTURE_A, 1);
    expect(mergePendingRefs([nurture], evaluate)).toEqual({ first: nurture, last_acq: null, nurture_last: nurture });
  });

  it('skips rejected refs everywhere, even when they are the earliest and the latest', () => {
    const kept = slot(ACQ_A, 5);
    expect(mergePendingRefs([slot(DEAD, 1), kept, slot(DEAD, 9)], evaluate)).toEqual({ first: kept, last_acq: kept, nurture_last: null });
    expect(mergePendingRefs([slot(DEAD, 1)], evaluate)).toEqual(EMPTY);
    expect(mergePendingRefs([], evaluate)).toEqual(EMPTY);
  });

  it('keeps the earliest arrival of a repeated ref, and its carrier', () => {
    const early = slot(ACQ_A, 1, { carried_by: 'cookie' });
    expect(mergePendingRefs([slot(ACQ_A, 9), early], evaluate)).toEqual({ first: early, last_acq: early, nurture_last: null });
  });

  it('treats the same ref with another relay as a separate slot', () => {
    const [plain, relayed] = [slot(ACQ_A, 1), slot(ACQ_A, 2, { via: ACQ_B })];
    expect(mergePendingRefs([relayed, plain], evaluate)).toEqual({ first: plain, last_acq: relayed, nurture_last: null });
  });

  it('orders by instant, not by text', () => {
    const whole = slot(ACQ_A, 1, { arrived_at: '2026-03-01T00:00:00Z' });
    const later = slot(ACQ_B, 1, { arrived_at: '2026-03-01T00:00:00.5Z' });
    expect(mergePendingRefs([later, whole], evaluate)).toMatchObject({ first: whole, last_acq: later });
  });

  it('stores the canonical ref returned by the evaluation', () => {
    const typed = slot(ACQ_A.toLowerCase(), 1);
    const merged = mergePendingRefs([typed], (candidate) => evaluate({ ...candidate, ref: candidate.ref.toUpperCase() }));
    expect(merged.first?.ref).toBe(ACQ_A);
  });

  it('gives the same result for every order of the candidates, and is idempotent', () => {
    const anySlot = fc.record({
      ref: fc.constantFrom(ACQ_A, ACQ_B, NURTURE_A, NURTURE_B, DEAD),
      via: fc.constantFrom(null, ACQ_A),
      arrived_at: fc.constantFrom('2026-03-01T00:00:00Z', '2026-03-01T00:00:00.000Z', '2026-03-02T00:00:00Z'),
      carried_by: fc.constantFrom('url' as const, 'login_state' as const, 'cookie' as const),
    });
    const shuffled = fc
      .array(anySlot, { maxLength: 8 })
      .chain((slots) => fc.tuple(fc.constant(slots), fc.shuffledSubarray(slots, { minLength: slots.length })));
    fc.assert(fc.property(shuffled, ([slots, other]) => {
      const merged = mergePendingRefs(slots, evaluate);
      expect(mergePendingRefs(other, evaluate)).toEqual(merged);
      expect(mergePendingRefs(slotsOf(merged), evaluate)).toEqual(merged);
    }));
  });
});

describe('slotsOf and hasPending', () => {
  it('lists a slot that fills two roles once', () => {
    const [a, n] = [slot(ACQ_A, 1), slot(NURTURE_A, 2)];
    expect(slotsOf({ first: a, last_acq: { ...a }, nurture_last: n })).toEqual([a, n]);
    expect(slotsOf(EMPTY)).toEqual([]);
  });

  it('tells whether anything is pending', () => {
    expect(hasPending(EMPTY)).toBe(false);
    expect(hasPending({ ...EMPTY, nurture_last: slot(NURTURE_A, 1) })).toBe(true);
  });
});

describe('SlotSchema', () => {
  const signed = vectors.vectors[0]!.signed_ref;

  it('accepts bare and signed refs in canonical form', () => {
    expect(SlotSchema.safeParse(slot(signed, 1, { via: ACQ_A, carried_by: 'login_state' })).success).toBe(true);
    expect(PendingRefsSchema.safeParse({ ...EMPTY, first: slot(ACQ_A, 1) }).success).toBe(true);
  });

  it.each<[string, object]>([
    ['a lowercase ref', { ref: ACQ_A.toLowerCase() }],
    ['a wrong check character', { ref: vectors.rejections[1]!.bare_ref }],
    ['free text as a relay', { via: 'person@example.invalid' }],
    ['a time without Z', { arrived_at: '2026-03-01T00:00:00+00:00' }],
    ['a carrier that is not a slot', { carried_by: 'inline_conversion' }],
    ['an extra field', { user_id: 'user-42' }],
  ])('rejects %s', (_name, change) => {
    expect(SlotSchema.safeParse({ ...slot(ACQ_A, 1), ...change }).success).toBe(false);
  });

  it('requires all three roles and nothing else', () => {
    expect(PendingRefsSchema.safeParse({ first: null, last_acq: null }).success).toBe(false);
    expect(PendingRefsSchema.safeParse({ ...EMPTY, extra: null }).success).toBe(false);
  });
});
