import type { AttributionInput, AttributionTouch } from '@waggle/contracts/domain';
import { ATTRIBUTION_VIEWS, REF_INTEGRITIES, REGISTRY_STATUSES } from '@waggle/contracts/enums';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { computeRunCredits } from './credits';
import { conversion, ENTERED_AT, id, input, target } from './testing/fixtures';

const DAY = 86_400_000_000;
const WINDOW_DAYS = 30;

/** ENTERED_AT shifted by a number of microseconds. */
function isoAt(offsetMicros: number): string {
  const micros = Date.parse(ENTERED_AT) * 1_000 + offsetMicros;
  const ms = Math.floor(micros / 1_000);
  return `${new Date(ms).toISOString().slice(0, -1)}${String(micros - ms * 1_000).padStart(3, '0')}Z`;
}

// Half of the offsets sit around the conversion, the duplicate-hop limit and the window start.
const arbOffset = fc.oneof(
  fc.integer({ min: -40 * DAY, max: 2 * DAY }),
  fc.tuple(fc.constantFrom(0, -5_000_000, -WINDOW_DAYS * DAY), fc.integer({ min: -2, max: 2 })).map(([at, by]) => at + by),
);
const arbTouch = fc.record({
  offset: arbOffset,
  subject: fc.integer({ min: 1, max: 3 }),
  placement: fc.option(fc.integer({ min: 1, max: 3 }), { nil: null }),
  hasTarget: fc.boolean(),
  touch_type: fc.constantFrom('click', 'relay', 'referral'),
  ref_integrity: fc.constantFrom(...REF_INTEGRITIES.filter((value) => value !== 'utm_only')),
  isUtmOnly: fc.boolean(),
  registry_status: fc.constantFrom('verified', 'unverified', ...REGISTRY_STATUSES),
  mixed_integrity: fc.boolean(),
  is_nurture: fc.boolean(),
});

/** Offsets by touch id let the assertions check time without the engine's own timestamp parser. */
const arbRun = fc.array(arbTouch, { maxLength: 40 }).map((specs) => {
  const offsets = new Map<string, number>();
  const touches = specs.map((spec, i): AttributionTouch => {
    offsets.set(id('touch', i), spec.offset);
    const placement = spec.isUtmOnly ? null : spec.placement;
    return {
      id: id('touch', i),
      subject_id: id('subject', spec.subject),
      touch_type: spec.isUtmOnly ? 'utm_only' : spec.touch_type,
      touch_class: 'click',
      placement_ref_id: placement === null ? null : id('placement', placement),
      credit_target: placement !== null && spec.hasTarget ? target(placement) : null,
      ref_integrity: spec.isUtmOnly ? 'utm_only' : spec.ref_integrity,
      mixed_integrity: spec.mixed_integrity,
      registry_status: spec.registry_status,
      is_nurture: spec.is_nurture,
      arrived_at: isoAt(spec.offset),
    };
  });
  return { touches, offsets };
});
const arbFilter = fc.constantFrom<AttributionInput['integrity_filter']>('all', 'signed_only');
// Subject 4 never has a touch.
const conversions = [1, 2, 3, 4].map((n) => conversion({ id: id('conversion', n), subject_id: id('subject', n) }));

describe('credit invariants', () => {
  it('sums to exactly 1,000,000 micros per conversion and view, in valid shares', () => {
    fc.assert(
      fc.property(arbRun, arbFilter, ({ touches }, integrity_filter) => {
        const totals = new Map<string, number>();
        for (const row of computeRunCredits(input({ conversions, touches, integrity_filter }))) {
          expect(Number.isInteger(row.credit_micros) && row.credit_micros >= 0).toBe(true);
          expect(Object.is(row.credit_micros, -0)).toBe(false);
          const key = `${row.conversion_id} ${row.view}`;
          totals.set(key, (totals.get(key) ?? 0) + row.credit_micros);
        }
        const expected = conversions.flatMap(({ id }) => ATTRIBUTION_VIEWS.map((view) => [`${id} ${view}`, 1_000_000]));
        expect([...totals]).toEqual(expected);
      }),
      { numRuns: 200 },
    );
  });

  it('does not depend on the order of the touches', () => {
    const arbShuffled = arbRun.chain(({ touches }) =>
      fc.tuple(fc.constant(touches), fc.shuffledSubarray(touches, { minLength: touches.length })));
    fc.assert(
      fc.property(arbShuffled, arbFilter, ([touches, shuffled], integrity_filter) => {
        expect(computeRunCredits(input({ conversions, touches: shuffled, integrity_filter })))
          .toEqual(computeRunCredits(input({ conversions, touches, integrity_filter })));
      }),
      { numRuns: 200 },
    );
  });

  it('credits only touches of the same subject between the window start and the conversion', () => {
    fc.assert(
      fc.property(arbRun, arbFilter, ({ touches, offsets }, integrity_filter) => {
        const subjectOf = new Map([...touches, ...conversions].map((item) => [item.id, item.subject_id]));
        for (const row of computeRunCredits(input({ conversions, touches, integrity_filter }))) {
          if (row.touch_id === null) continue;
          expect(offsets.get(row.touch_id)).toBeLessThanOrEqual(0);
          expect(offsets.get(row.touch_id)).toBeGreaterThanOrEqual(-WINDOW_DAYS * DAY);
          expect(subjectOf.get(row.touch_id)).toBe(subjectOf.get(row.conversion_id));
        }
      }),
      { numRuns: 200 },
    );
  });
});
