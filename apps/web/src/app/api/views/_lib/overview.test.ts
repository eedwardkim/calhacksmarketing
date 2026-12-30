import { AttributionSummaryRowSchema } from '@waggle/contracts/dtos';
import * as fc from 'fast-check';
import { v7 as uuidv7 } from 'uuid';
import { describe, expect, it } from 'vitest';
import { buildAttribution, headline } from './overview';
import type { BucketRow } from './program';

type Credit = NonNullable<Parameters<typeof buildAttribution>[1]>[number];
const VIEWS = ['first_touch', 'last_touch'] as const;
const MICROS = 1_000_000;

const bucket = (name: string): BucketRow => ({ id: uuidv7(), name, channel_group: 'Social', is_nurture_default: false });
const BUCKETS = [bucket('A'), bucket('B'), bucket('C')];
const NAMES = ['A', 'B', 'C', 'Unattributed'] as const;
type Name = (typeof NAMES)[number];

/** One conversion: who it belongs to, and which row each view credits. */
interface Conversion {
  subject: number;
  first_touch: Name;
  last_touch: Name;
}

/** What the query returns: whole conversions and distinct subjects for each view and row. */
function creditsOf(conversions: readonly Conversion[]): Credit[] {
  return VIEWS.flatMap((view) =>
    NAMES.flatMap((name) => {
      const own = conversions.filter((conversion) => conversion[view] === name);
      if (own.length === 0) return [];
      const id = BUCKETS.find((candidate) => candidate.name === name)?.id ?? null;
      return [{
        view, credit_kind: id === null ? 'unattributed' : 'attributed', source_bucket_id: id, micros: own.length * MICROS,
        subjects: new Set(own.map(({ subject }) => subject)).size, mixed_integrity: false,
      } satisfies Credit];
    }),
  );
}

/** Conversions of as many subjects, [first touch, last touch, how many]. */
const journeys = (...groups: [Name, Name, number][]): Conversion[] =>
  groups.flatMap(([first_touch, last_touch, count], group) =>
    Array.from({ length: count }, (_, i) => ({ subject: group * 1000 + i, first_touch, last_touch })));

function shown(conversions: readonly Conversion[]) {
  const { rows, totalHidden } = buildAttribution(BUCKETS, creditsOf(conversions), ['first_party']);
  rows.forEach((row) => AttributionSummaryRowSchema.parse(row));
  const of = (name: Name) => rows.find((row) => row.label === name);
  const count = (name: Name, view: (typeof VIEWS)[number]) => {
    const micros = of(name)?.[`${view}_credit_micros`] ?? null;
    return micros === null ? null : micros / MICROS;
  };
  return { rows, totalHidden, of, counts: (view: (typeof VIEWS)[number]) => NAMES.map((name) => count(name, view)) };
}

describe('rows', () => {
  it('has every bucket in its own order, then each residual as a row without a bucket', () => {
    const { rows } = shown(journeys(['A', 'A', 12], ['C', 'C', 90]));
    expect(rows.map(({ label, credit_kind, source_bucket_id }) => [label, credit_kind, source_bucket_id])).toEqual([
      ...BUCKETS.map(({ id, name }) => [name, 'attributed', id]),
      ['Unregistered link', 'unregistered_utm', null], ['Site origin unknown', 'relay_origin_unknown', null], ['Unattributed', 'unattributed', null],
    ]);
  });

  it('is unavailable, and nothing is flagged, before the first run', () => {
    const { rows, totalHidden } = buildAttribution(BUCKETS, null, ['first_party']);
    expect(totalHidden).toBe(false);
    expect(rows).toHaveLength(6);
    for (const row of rows) {
      expect(AttributionSummaryRowSchema.parse(row)).toMatchObject({ first_touch_credit_micros: null, last_touch_credit_micros: null, model_sensitive: false });
    }
  });
});

describe('model-sensitive flag', () => {
  /** `first` against `last` conversions of A; B is large enough to stay clear of both thresholds and of A's rank. */
  const flagOf = (first: number, last: number) => {
    const same = Math.min(first, last);
    const moved = Math.abs(first - last);
    return shown(journeys(['A', 'A', same], first > last ? ['A', 'B', moved] : ['B', 'A', moved], ['B', 'B', 500], ['C', 'C', 900])).of('A');
  };

  it.each([
    [28, 35, true], // 7 / 35 is exactly 0.20
    [35, 28, true],
    [29, 35, false], // 0.17
    [12, 15, true], // both thresholds met exactly
    [11, 14, false], // 0.21, but fewer than 15
    [20, 20, false],
  ])('first %i against last %i is %s', (first, last, expected) => {
    expect(flagOf(first, last)).toMatchObject({ first_touch_credit_micros: first * MICROS, last_touch_credit_micros: last * MICROS, model_sensitive: expected });
  });

  it('marks both rows that swap ranks, however small the difference', () => {
    // First: A 101, B 100. Last: A 100, B 101.
    const { of } = shown(journeys(['A', 'A', 100], ['B', 'B', 100], ['A', 'B', 1], ['C', 'C', 900]));
    expect(['A', 'B', 'C'].map((name) => of(name as Name)?.model_sensitive)).toEqual([true, true, false]);
  });

  it('does not call a tie in one view a swap', () => {
    // First: A 100, B 100. Last: A 99, B 101.
    const { of } = shown(journeys(['A', 'A', 99], ['B', 'B', 100], ['A', 'B', 1], ['C', 'C', 900]));
    expect(['A', 'B', 'C'].map((name) => of(name as Name)?.model_sensitive)).toEqual([false, false, false]);
  });
});

describe('suppression', () => {
  it('shows ten and hides nine together with the smallest row that would give it away', () => {
    expect(shown(journeys(['A', 'A', 10], ['B', 'B', 10])).counts('last_touch').slice(0, 2)).toEqual([10, 10]);
    const { counts, totalHidden } = shown(journeys(['A', 'A', 9], ['B', 'B', 20], ['C', 'C', 30]));
    expect(totalHidden).toBe(false);
    for (const view of VIEWS) expect(counts(view)).toEqual([null, null, 30, null]);
  });

  it('protects each view on its own', () => {
    const { counts } = shown(journeys(['A', 'A', 15], ['A', 'B', 5], ['B', 'B', 20], ['C', 'B', 3], ['C', 'C', 30]));
    expect(counts('first_touch')).toEqual([20, 20, 33, null]);
    expect(counts('last_touch')).toEqual([15, 28, 30, null]);
    const small = shown(journeys(['A', 'A', 4], ['A', 'B', 10], ['B', 'B', 20], ['C', 'C', 30]));
    expect(small.counts('first_touch')).toEqual([14, 20, 30, null]);
    expect(small.counts('last_touch').filter((count) => count !== null)).toEqual([30]); // B and C tie, one of them covers A
  });

  it('hides a lone small row and says that the total has to go too', () => {
    const { counts, totalHidden } = shown(journeys(['A', 'A', 7]));
    expect(counts('first_touch')).toEqual([null, null, null, null]);
    expect(totalHidden).toBe(true);
  });

  it('never leaves a hidden conversion count that the visible ones and the total give away', () => {
    const name = fc.constantFrom(...NAMES);
    const subject = fc.array(fc.record({ first_touch: name, last_touch: name }), { minLength: 1, maxLength: 3 });
    fc.assert(
      fc.property(fc.array(subject, { minLength: 1, maxLength: 70 }), (subjects) => {
        const conversions = subjects.flatMap((own, i) => own.map((conversion) => ({ subject: i, ...conversion })));
        const { counts, of, totalHidden } = shown(conversions);
        for (const view of VIEWS) {
          const visible = counts(view);
          const truth = NAMES.map((candidate) => conversions.filter((conversion) => conversion[view] === candidate).length);
          visible.forEach((count, i) => count === null || expect(count).toBe(truth[i]));
          expect(visible.every((count) => count === null || count >= 10)).toBe(true);
          const hidden = truth.filter((count, i) => visible[i] === null && count > 0);
          // One hidden row is the total minus the others. No hidden row at all adds up to a hidden total.
          if (totalHidden) expect(hidden.length).toBeGreaterThan(0);
          else expect(hidden.length).not.toBe(1);
        }
        for (const candidate of NAMES) {
          const row = of(candidate);
          if (row?.first_touch_credit_micros === null || row?.last_touch_credit_micros === null) expect(row.model_sensitive).toBe(false);
        }
      }),
      { numRuns: 300 },
    );
  });
});

describe('headline', () => {
  it('states the count, or that there is none to show, or that no goal is set', () => {
    expect(headline('Ordered', 1234)).toMatch(/Ordered.*1,234/);
    expect(headline('Ordered', null)).toMatch(/^Ordered\D*$/);
    expect(headline(null, null)).toMatch(/^\D+$/);
  });
});
