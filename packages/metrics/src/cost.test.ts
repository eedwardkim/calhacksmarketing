import type { CostBreakdown, CostEntry, CostScope } from '@waggle/contracts';
import { CostBreakdownSchema } from '@waggle/contracts';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import gf13 from '../../../infra/fixtures/golden/gf-13.json';
import { computeCostBreakdown, computeCostPerGoal, computeCostTotals, loadedCost, periodContains } from './cost';

const uuid = (n: number) => `01940000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const PROGRAM = uuid(1);
const BUCKET = uuid(10);
const OTHER_BUCKET = uuid(11);
const PLACEMENT = uuid(20);
const OTHER_PLACEMENT = uuid(21);
const CAMPAIGN = uuid(30);

const MARCH = { period_start: '2026-03-01', period_end: '2026-03-31' };
const MID_MARCH = { period_start: '2026-03-10', period_end: '2026-03-20' };

const TARGETS = {
  source_bucket: { source_bucket_id: BUCKET, placement_ref_id: null, campaign_id: null, drop_key: null },
  placement_ref: { source_bucket_id: null, placement_ref_id: PLACEMENT, campaign_id: null, drop_key: null },
  campaign: { source_bucket_id: null, placement_ref_id: null, campaign_id: CAMPAIGN, drop_key: null },
  shared_overhead: { source_bucket_id: null, placement_ref_id: null, campaign_id: null, drop_key: 'print-run' },
};

let nextId = 1000;
function entry(
  scope_kind: CostEntry['scope_kind'],
  entry_kind: CostEntry['entry_kind'],
  cash_cents: number,
  overrides: Partial<CostEntry> = {},
): CostEntry {
  return {
    id: uuid(nextId++),
    org_id: uuid(2),
    program_id: PROGRAM,
    scope_kind,
    ...TARGETS[scope_kind],
    ...MARCH,
    entry_kind,
    allocation_mode: 'additive',
    replaces_preset: false,
    cash_cents,
    labor_minutes: 0,
    labor_rate_cents_snapshot: null,
    in_kind_cents: 0,
    loaded_cents: cash_cents,
    currency: 'USD',
    status: 'active',
    superseded_by_id: null,
    provenance: 'first_party',
    ...overrides,
  } as CostEntry;
}

const CARVE = { allocation_mode: 'carve_out' } as const;
const bucketScope: CostScope = {
  program_id: PROGRAM,
  ...MARCH,
  scope_kind: 'source_bucket',
  source_bucket_id: BUCKET,
  child_placement_ref_ids: [PLACEMENT, OTHER_PLACEMENT],
};
const programScope = (...source_bucket_ids: string[]): CostScope => ({
  program_id: PROGRAM,
  ...MARCH,
  scope_kind: 'program',
  source_bucket_ids,
});

const inBucket = (...entries: CostEntry[]) => computeCostBreakdown(entries, bucketScope);

function costed(status: 'actual' | 'preset', cash: number, overrides: Partial<CostBreakdown> = {}) {
  return {
    status,
    cash_cents: cash,
    labor_cents: 0,
    in_kind_cents: 0,
    loaded_cents: cash,
    currency: 'USD',
    partial_cost: false,
    actual_partial: false,
    ...overrides,
  };
}

function uncosted(partial_cost: boolean) {
  return {
    status: 'uncosted',
    cash_cents: null,
    labor_cents: null,
    in_kind_cents: null,
    loaded_cents: null,
    currency: null,
    partial_cost,
    actual_partial: false,
  };
}

describe('loadedCost', () => {
  const labor = (labor_minutes: number, labor_rate_cents: number | null) =>
    loadedCost({ cash_cents: 0, labor_minutes, labor_rate_cents, in_kind_cents: 0 }).labor_cents;

  it('adds cash, labor and in-kind', () => {
    // 61 min at 3000 cents/h is 3050 cents.
    expect(loadedCost({ cash_cents: 10_000, labor_minutes: 61, labor_rate_cents: 3000, in_kind_cents: 500 })).toEqual({
      labor_cents: 3050,
      loaded_cents: 13_550,
    });
  });

  it('rounds half a cent of labor up and less than half down', () => {
    expect(labor(1, 30)).toBe(1); // 0.5
    expect(labor(1, 29)).toBe(0); // 0.483
    expect(labor(1, 90)).toBe(2); // 1.5
  });

  it('stays exact when minutes times rate exceed 2^53', () => {
    // 24000002072000006 leaves 26 after division by 60, which rounds down. A double rounds up here.
    expect(labor(2_000_000_006, 12_000_001)).toBe(400_000_034_533_333);
  });

  it('refuses labor without a rate, but accepts no labor without a rate', () => {
    expect(() => labor(1, null)).toThrow(RangeError);
    expect(labor(0, null)).toBe(0);
  });
});

describe('periodContains', () => {
  it('includes both ends', () => {
    expect(periodContains(MARCH, MARCH)).toBe(true);
    expect(periodContains(MARCH, MID_MARCH)).toBe(true);
    expect(periodContains(MID_MARCH, MARCH)).toBe(false);
    expect(periodContains(MARCH, { period_start: '2026-02-28', period_end: '2026-03-31' })).toBe(false);
    expect(periodContains(MARCH, { period_start: '2026-03-01', period_end: '2026-04-01' })).toBe(false);
  });
});

describe('computeCostBreakdown for a bucket', () => {
  it('reproduces GF-13', () => {
    const entries = gf13.entries.map((row) => {
      const { cash_cents, labor_minutes, labor_rate_cents_snapshot, in_kind_cents, expected_loaded_cents } = row;
      expect(
        loadedCost({ cash_cents, labor_minutes, labor_rate_cents: labor_rate_cents_snapshot, in_kind_cents }).loaded_cents,
      ).toBe(expected_loaded_cents);
      return entry(row.scope_kind as CostEntry['scope_kind'], row.entry_kind as CostEntry['entry_kind'], cash_cents, {
        labor_minutes,
        labor_rate_cents_snapshot,
        in_kind_cents,
        allocation_mode: row.allocation_mode as CostEntry['allocation_mode'],
        ...(row.drop_key === undefined ? {} : { drop_key: row.drop_key }),
      });
    });
    // 9550 of the preset are left (6000 cash, 3050 labor, 500 in-kind), plus the 4000 that were carved out.
    const total = gf13.expected.carve_out_residual_cents + 4000;
    expect(total).toBe(13_550);
    expect(inBucket(...entries)).toEqual(
      costed('actual', 10_000, { labor_cents: 3050, in_kind_cents: 500, loaded_cents: total, actual_partial: true }),
    );

    const totals = computeCostTotals({
      program_id: PROGRAM,
      ...MARCH,
      entries,
      buckets: [{ source_bucket_id: BUCKET, child_placement_ref_ids: [PLACEMENT] }],
    });
    expect(totals.shared_overhead).toEqual(costed('actual', 0, { labor_cents: 1, loaded_cents: 1 }));
    expect(totals.program_total.loaded_cents).toBe(13_551);
  });

  it('keeps uncosted apart from an explicit zero', () => {
    expect(inBucket()).toEqual(uncosted(false));
    expect(inBucket(entry('source_bucket', 'actual', 0))).toEqual(costed('actual', 0));
  });

  it('calls a breakdown actual as soon as one counted entry is', () => {
    expect(inBucket(entry('source_bucket', 'preset', 700)).status).toBe('preset');
    expect(inBucket(entry('source_bucket', 'preset', 700), entry('placement_ref', 'actual', 1)).status).toBe('actual');
  });

  it('recomputes loaded cents instead of trusting the row', () => {
    expect(inBucket(entry('source_bucket', 'actual', 700, { loaded_cents: 9999 })).loaded_cents).toBe(700);
  });

  it('ignores superseded entries, other programs, other buckets, unlisted placements, campaigns and overhead', () => {
    expect(
      inBucket(
        entry('source_bucket', 'actual', 700),
        entry('source_bucket', 'actual', 1, { status: 'superseded' }),
        entry('source_bucket', 'actual', 2, { program_id: uuid(3) }),
        entry('source_bucket', 'actual', 4, { source_bucket_id: OTHER_BUCKET }),
        entry('placement_ref', 'actual', 8, { placement_ref_id: uuid(29) }),
        entry('campaign', 'actual', 16),
        entry('shared_overhead', 'actual', 32),
      ),
    ).toEqual(costed('actual', 700));
  });

  it('leaves out an entry that crosses the scope period and says so', () => {
    const inside = entry('source_bucket', 'actual', 700);
    const crossing = entry('source_bucket', 'actual', 900, { period_start: '2026-03-31', period_end: '2026-04-30' });
    const nextMonth = entry('source_bucket', 'actual', 900, { period_start: '2026-04-01', period_end: '2026-04-30' });
    expect(inBucket(inside, crossing)).toEqual(costed('actual', 700, { partial_cost: true }));
    expect(inBucket(inside, nextMonth)).toEqual(costed('actual', 700));
    expect(inBucket(crossing)).toEqual(uncosted(true));

    // One shared day is enough to overlap, on either side.
    const untilFirstDay = entry('source_bucket', 'actual', 900, { period_start: '2026-02-01', period_end: '2026-03-01' });
    const lastMonth = entry('source_bucket', 'actual', 900, { period_start: '2026-02-01', period_end: '2026-02-28' });
    expect(inBucket(untilFirstDay)).toEqual(uncosted(true));
    expect(inBucket(lastMonth)).toEqual(uncosted(false));
  });

  it('refuses to add two currencies, but only looks at entries that count', () => {
    const usd = entry('source_bucket', 'actual', 700);
    expect(() => inBucket(usd, entry('placement_ref', 'actual', 1, { currency: 'EUR' }))).toThrow(RangeError);
    expect(inBucket(usd, entry('campaign', 'actual', 1, { currency: 'EUR' })).currency).toBe('USD');
  });

  it('is partial when only some placements are costed and the bucket has no cost of its own', () => {
    const first = entry('placement_ref', 'actual', 10);
    const second = entry('placement_ref', 'actual', 20, { placement_ref_id: OTHER_PLACEMENT });
    expect(inBucket(first)).toEqual(costed('actual', 10, { partial_cost: true }));
    expect(inBucket(first, second)).toEqual(costed('actual', 30));
    expect(inBucket(first, entry('source_bucket', 'actual', 5))).toEqual(costed('actual', 15));
  });
});

describe('settling presets', () => {
  const preset = (cash: number, overrides?: Partial<CostEntry>) => entry('source_bucket', 'preset', cash, overrides);
  const child = (cash: number, overrides?: Partial<CostEntry>) => entry('placement_ref', 'actual', cash, overrides);

  it('carves placement costs out of the bucket preset', () => {
    expect(inBucket(preset(4000), child(3999, CARVE))).toEqual(costed('actual', 4000, { actual_partial: true }));
    expect(inBucket(preset(4000), child(4000, CARVE))).toEqual(costed('actual', 4000));
    expect(inBucket(preset(4000), child(4001, CARVE))).toEqual(costed('actual', 4001));
  });

  it('sums the carve-outs of all placements before comparing them with the preset', () => {
    const second = child(3000, { ...CARVE, placement_ref_id: OTHER_PLACEMENT });
    expect(inBucket(preset(10_000), child(4000, CARVE), second)).toEqual(costed('actual', 10_000, { actual_partial: true }));
    expect(inBucket(preset(6000), child(4000, CARVE), second)).toEqual(costed('actual', 7000));
  });

  it('adds additive placement costs on top', () => {
    expect(inBucket(preset(10_000), child(4000))).toEqual(costed('actual', 14_000));
    // 10000 - 1000 + 1000 + 4000
    expect(inBucket(preset(10_000), child(4000), child(1000, { ...CARVE, placement_ref_id: OTHER_PLACEMENT }))).toEqual(
      costed('actual', 14_000, { actual_partial: true }),
    );
  });

  it('drops the preset for a claim that replaces it, in either allocation mode', () => {
    expect(inBucket(preset(10_000), child(4000, { ...CARVE, replaces_preset: true }))).toEqual(costed('actual', 4000));
    expect(inBucket(preset(10_000), child(4000, { replaces_preset: true }))).toEqual(costed('actual', 4000));
  });

  it('matches presets on drop_key, null included, and on the period', () => {
    const flyers = { drop_key: 'flyers' };
    expect(inBucket(preset(10_000, flyers), child(4000, { ...CARVE, ...flyers })).cash_cents).toBe(10_000);
    expect(inBucket(preset(10_000, flyers), child(4000, CARVE))).toEqual(costed('actual', 14_000));
    expect(inBucket(preset(10_000), child(4000, { ...CARVE, ...flyers }))).toEqual(costed('actual', 14_000));
    expect(inBucket(preset(10_000, MID_MARCH), child(4000, CARVE))).toEqual(costed('actual', 14_000));
  });

  it('replaces a preset outright by an actual of the same target that covers its period', () => {
    const own = (cash: number, overrides?: Partial<CostEntry>) => entry('source_bucket', 'actual', cash, overrides);
    expect(inBucket(preset(10_000), own(7000, CARVE))).toEqual(costed('actual', 7000));
    expect(inBucket(preset(10_000, MID_MARCH), own(7000))).toEqual(costed('actual', 7000));
    // One day short of the preset's period: a claim, in the actual's own allocation mode.
    const short = { period_start: '2026-03-01', period_end: '2026-03-30' };
    expect(inBucket(preset(10_000), own(7000, { ...CARVE, ...short }))).toEqual(
      costed('actual', 10_000, { actual_partial: true }),
    );
    expect(inBucket(preset(10_000), own(7000, short))).toEqual(costed('actual', 17_000));
    expect(inBucket(preset(10_000), own(7000, { drop_key: 'flyers' }))).toEqual(costed('actual', 17_000));
  });

  it('claims the narrowest preset, then the one with the lowest id', () => {
    const claim = child(3000, { ...CARVE, period_start: '2026-03-12', period_end: '2026-03-13' });
    // The narrow preset is used up: 0 + 3000, next to an untouched 10000.
    expect(inBucket(preset(10_000), preset(1000, MID_MARCH), claim)).toEqual(costed('actual', 13_000));

    const shifted = { period_start: '2026-03-11', period_end: '2026-03-21' }; // as long as MID_MARCH
    const small = (id: number) => preset(1000, { ...MID_MARCH, id: uuid(id) });
    const large = (id: number) => preset(10_000, { ...shifted, id: uuid(id) });
    expect(inBucket(large(502), small(501), claim).cash_cents).toBe(13_000);
    expect(inBucket(small(504), large(503), claim).cash_cents).toBe(11_000); // 7000 + 3000 + 1000
  });

  it("settles a placement's own preset first and claims the bucket's once, in the preset row's mode", () => {
    const own = (overrides?: Partial<CostEntry>) => entry('placement_ref', 'preset', 4000, overrides);
    const narrow = (cash: number, overrides?: Partial<CostEntry>) => child(cash, { ...MID_MARCH, ...overrides });

    // Placement: 3000 + 1000. Bucket: 10000 - 4000 + 4000.
    expect(inBucket(preset(10_000), own(CARVE), narrow(1000, CARVE)).cash_cents).toBe(10_000);
    // Placement: 0 + 6000. Bucket: 3000 is less than 6000.
    expect(inBucket(preset(3000), own(CARVE), narrow(6000, CARVE))).toEqual(costed('actual', 6000));
    // Placement: 4000 + 1000. Bucket: 4500 is less than 5000.
    expect(inBucket(preset(4500), own(CARVE), narrow(1000)).cash_cents).toBe(5000);
    // An additive preset row stays on top of the bucket's, although the actual itself is a carve-out.
    expect(inBucket(preset(10_000), own(), narrow(1000, CARVE)).cash_cents).toBe(14_000);
    // Replacing the placement's preset leaves the bucket's in place.
    expect(inBucket(preset(10_000), own(), narrow(1000, { replaces_preset: true })).cash_cents).toBe(11_000);
  });

  it("lets an actual that covers its placement's preset claim the bucket's in that preset's stead", () => {
    const own = entry('placement_ref', 'preset', 4000, CARVE);
    expect(inBucket(preset(10_000), own, child(4500, CARVE))).toEqual(costed('actual', 10_000, { actual_partial: true }));
    expect(inBucket(preset(10_000), own, child(4500))).toEqual(costed('actual', 14_500));
  });

  it('takes a part that was carved beyond its size out of in-kind, then labor, then cash', () => {
    // 100 cash, 50 labor (1 h at 50), 20 in-kind.
    const mixed = preset(100, { labor_minutes: 60, labor_rate_cents_snapshot: 50, in_kind_cents: 20 });
    const inKind = (cents: number) => child(0, { ...CARVE, in_kind_cents: cents });
    // Residual 170 - 40 = 130: in-kind gives its 20, labor the remaining 20. The claim itself adds 40 in-kind.
    expect(inBucket(mixed, inKind(40))).toEqual(
      costed('actual', 100, { labor_cents: 30, in_kind_cents: 40, loaded_cents: 170, actual_partial: true }),
    );
    // Residual 170 - 90 = 80: in-kind and labor are used up and cash gives 20.
    expect(inBucket(mixed, inKind(90))).toEqual(
      costed('actual', 80, { in_kind_cents: 90, loaded_cents: 170, actual_partial: true }),
    );
    // Residual 80 again, but labor is the part that was exceeded: in-kind gives its 20 and cash the other 20.
    const labor = child(0, { ...CARVE, labor_minutes: 60, labor_rate_cents_snapshot: 90 });
    expect(inBucket(mixed, labor)).toEqual(
      costed('actual', 80, { labor_cents: 90, loaded_cents: 170, actual_partial: true }),
    );
  });
});

describe('computeCostBreakdown for the other scopes', () => {
  const entries = [
    entry('source_bucket', 'preset', 10_000),
    entry('placement_ref', 'actual', 4000, CARVE),
    entry('campaign', 'preset', 300),
    entry('campaign', 'actual', 100, { ...CARVE, ...MID_MARCH }),
    entry('shared_overhead', 'actual', 50),
  ];

  it('uses only the own rows of a placement or a campaign', () => {
    const scope = { program_id: PROGRAM, ...MARCH };
    expect(computeCostBreakdown(entries, { ...scope, scope_kind: 'placement_ref', placement_ref_id: PLACEMENT })).toEqual(
      costed('actual', 4000),
    );
    expect(computeCostBreakdown(entries, { ...scope, scope_kind: 'campaign', campaign_id: CAMPAIGN })).toEqual(
      costed('actual', 300, { actual_partial: true }),
    );
    expect(computeCostBreakdown(entries, { ...scope, scope_kind: 'campaign', campaign_id: uuid(31) })).toEqual(uncosted(false));
  });

  it('includes campaigns and overhead in the program', () => {
    // 6000 + 4000 + 300 + 50
    expect(computeCostBreakdown(entries, programScope(BUCKET))).toEqual(costed('actual', 10_350, { actual_partial: true }));
  });

  it('is partial when a listed bucket has no entry of its own, and ignores buckets that are not listed', () => {
    const own = entry('source_bucket', 'actual', 700);
    const other = entry('source_bucket', 'actual', 900, { source_bucket_id: OTHER_BUCKET });
    expect(computeCostBreakdown([own], programScope(BUCKET, OTHER_BUCKET))).toEqual(costed('actual', 700, { partial_cost: true }));
    expect(computeCostBreakdown([own, other], programScope(BUCKET, OTHER_BUCKET))).toEqual(costed('actual', 1600));
    expect(computeCostBreakdown([own, other], programScope(BUCKET))).toEqual(costed('actual', 700));
    expect(computeCostBreakdown([own, other], programScope())).toEqual(costed('actual', 1600));
  });

  it('pools bucket presets it cannot tell apart and reports the lower bound as partial', () => {
    const large = entry('source_bucket', 'preset', 10_000);
    const small = entry('source_bucket', 'preset', 2000, { source_bucket_id: OTHER_BUCKET });
    const both = programScope(BUCKET, OTHER_BUCKET);

    const carved = entry('placement_ref', 'actual', 5000, CARVE);
    // 12000 - 5000 + 5000. Exact would be 10000 + 5000 if the placement belongs to the small bucket.
    expect(computeCostBreakdown([large, small, carved], both)).toEqual(
      costed('actual', 12_000, { partial_cost: true, actual_partial: true }),
    );
    // One of the presets is gone, at most the large one, and the claim does not carve anything out of the other.
    for (const allocation_mode of ['additive', 'carve_out'] as const) {
      const replacing = entry('placement_ref', 'actual', 500, { allocation_mode, replaces_preset: true });
      expect(computeCostBreakdown([large, small, replacing], both)).toEqual(costed('actual', 2500, { partial_cost: true }));
    }

    // Nothing ambiguous: an additive cost, and a claim by a bucket on its own preset.
    expect(computeCostBreakdown([large, small, entry('placement_ref', 'actual', 5000)], both)).toEqual(costed('actual', 17_000));
    const ownClaim = entry('source_bucket', 'actual', 3000, { ...CARVE, ...MID_MARCH, source_bucket_id: OTHER_BUCKET });
    expect(computeCostBreakdown([large, small, ownClaim], both)).toEqual(costed('actual', 13_000));
  });

  it('is partial when a placement cost may have met the preset of another bucket', () => {
    const preset = entry('source_bucket', 'preset', 10_000);
    const other = entry('source_bucket', 'actual', 700, { source_bucket_id: OTHER_BUCKET });
    const carved = entry('placement_ref', 'actual', 4000, CARVE);
    // Exact is 14700 if the placement belongs to the other bucket, which has no preset to carve from.
    expect(computeCostBreakdown([preset, other, carved], programScope(BUCKET, OTHER_BUCKET))).toEqual(
      costed('actual', 10_700, { partial_cost: true, actual_partial: true }),
    );
    expect(computeCostBreakdown([preset, carved], programScope())).toEqual(
      costed('actual', 10_000, { partial_cost: true, actual_partial: true }),
    );

    // The narrower preset of the other bucket is taken away. Exact is 2500 if the placement belongs to the first.
    const narrower = entry('source_bucket', 'preset', 2000, { ...MID_MARCH, source_bucket_id: OTHER_BUCKET });
    const replacing = entry('placement_ref', 'actual', 500, { ...MID_MARCH, replaces_preset: true });
    expect(computeCostBreakdown([preset, narrower, replacing], programScope(BUCKET, OTHER_BUCKET))).toEqual(
      costed('actual', 10_500, { partial_cost: true }),
    );
  });
});

describe('computeCostTotals', () => {
  it('settles every bucket on its own and keeps overhead and campaigns out of the channels', () => {
    const totals = computeCostTotals({
      program_id: PROGRAM,
      ...MARCH,
      entries: [
        entry('source_bucket', 'preset', 10_000),
        entry('source_bucket', 'preset', 2000, { source_bucket_id: OTHER_BUCKET }),
        entry('placement_ref', 'actual', 5000, CARVE),
        entry('campaign', 'actual', 300),
        entry('shared_overhead', 'actual', 50),
      ],
      buckets: [
        { source_bucket_id: BUCKET, child_placement_ref_ids: [OTHER_PLACEMENT] },
        { source_bucket_id: OTHER_BUCKET, child_placement_ref_ids: [PLACEMENT] },
        { source_bucket_id: uuid(12), child_placement_ref_ids: [] },
      ],
    });
    expect([...totals.buckets]).toEqual([
      [BUCKET, costed('preset', 10_000)],
      [OTHER_BUCKET, costed('actual', 5000)],
      [uuid(12), uncosted(false)],
    ]);
    expect(totals.channel_total).toEqual(costed('actual', 15_000, { partial_cost: true }));
    expect(totals.campaigns).toEqual(costed('actual', 300));
    expect(totals.shared_overhead).toEqual(costed('actual', 50));
    expect(totals.program_total).toEqual(costed('actual', 15_350, { partial_cost: true }));
    expect([totals.costed_bucket_count, totals.bucket_count, totals.coverage_label]).toEqual([2, 3, '(2 of 3 buckets costed)']);
  });

  it('has no channel total without a costed bucket', () => {
    const totals = computeCostTotals({
      program_id: PROGRAM,
      ...MARCH,
      entries: [entry('shared_overhead', 'preset', 50)],
      buckets: [{ source_bucket_id: BUCKET, child_placement_ref_ids: [] }],
    });
    expect(totals.channel_total).toEqual(uncosted(true));
    expect(totals.program_total).toEqual(costed('preset', 50, { partial_cost: true }));
    expect(totals.coverage_label).toBe('(0 of 1 buckets costed)');
  });

  it('refuses to add buckets in different currencies', () => {
    const entries = [
      entry('source_bucket', 'actual', 1),
      entry('source_bucket', 'actual', 1, { source_bucket_id: OTHER_BUCKET, currency: 'EUR' }),
    ];
    const buckets = [BUCKET, OTHER_BUCKET].map((id) => ({ source_bucket_id: id, child_placement_ref_ids: [] }));
    expect(() => computeCostTotals({ program_id: PROGRAM, ...MARCH, entries, buckets })).toThrow(RangeError);
  });

  it('is never below the pooled program scope, whatever the input order', () => {
    const cents = fc.integer({ min: 0, max: 500 });
    const mode = fc.constantFrom('additive' as const, 'carve_out' as const);
    const claim = fc.record({ in_kind_cents: cents, allocation_mode: mode, replaces_preset: fc.boolean() });
    const arbEntries = fc
      .record({
        presets: fc.tuple(cents, cents, cents, cents),
        bucketClaims: fc.array(fc.tuple(fc.constantFrom(BUCKET, OTHER_BUCKET), cents, claim), { maxLength: 2 }),
        placementClaims: fc.array(fc.tuple(fc.constantFrom(PLACEMENT, OTHER_PLACEMENT, uuid(22)), cents, claim), { maxLength: 4 }),
      })
      .map(({ presets: [cashA, inKindA, cashB, inKindB], bucketClaims, placementClaims }) => [
        entry('source_bucket', 'preset', cashA, { in_kind_cents: inKindA }),
        entry('source_bucket', 'preset', cashB, { in_kind_cents: inKindB, source_bucket_id: OTHER_BUCKET }),
        ...bucketClaims.map(([id, cash, rest]) =>
          entry('source_bucket', 'actual', cash, { ...MID_MARCH, ...rest, source_bucket_id: id }),
        ),
        ...placementClaims.map(([id, cash, rest]) => entry('placement_ref', 'actual', cash, { ...rest, placement_ref_id: id })),
      ]);
    fc.assert(
      fc.property(arbEntries, (entries) => {
        const buckets = [
          { source_bucket_id: BUCKET, child_placement_ref_ids: [PLACEMENT] },
          { source_bucket_id: OTHER_BUCKET, child_placement_ref_ids: [OTHER_PLACEMENT, uuid(22)] },
        ];
        const exact = computeCostTotals({ program_id: PROGRAM, ...MARCH, entries, buckets }).program_total;
        const pooled = computeCostBreakdown(entries, programScope(BUCKET, OTHER_BUCKET));
        for (const result of [exact, pooled]) {
          CostBreakdownSchema.parse(result);
          expect((result.cash_cents ?? 0) + (result.labor_cents ?? 0) + (result.in_kind_cents ?? 0)).toBe(result.loaded_cents);
        }
        expect(pooled.loaded_cents).toBeLessThanOrEqual(exact.loaded_cents ?? 0);
        if (!pooled.partial_cost) expect(pooled.loaded_cents).toBe(exact.loaded_cents);
        expect(computeCostBreakdown([...entries].reverse(), programScope(BUCKET, OTHER_BUCKET))).toEqual(pooled);
      }),
      { numRuns: 300 },
    );
  });
});

describe('computeCostPerGoal', () => {
  const bucket = (goals: number, ...entries: CostEntry[]) => ({ cost: inBucket(...entries), goals });
  const spent = (cash: number, in_kind_cents = 0) => entry('source_bucket', 'actual', cash, { in_kind_cents });

  it('divides by the goals of costed buckets only', () => {
    const buckets = [bucket(3, spent(1000, 500)), bucket(2, spent(500)), bucket(95)];
    // Cash 1500 / 5, loaded 2000 / 5.
    expect(computeCostPerGoal({ basis: 'cash', buckets })).toEqual({
      cents_per_goal: 300,
      costed_buckets: 2,
      total_buckets: 3,
      label: '(2 of 3 buckets costed)',
    });
    expect(computeCostPerGoal({ basis: 'loaded', buckets }).cents_per_goal).toBe(400);
  });

  it('rounds half a cent up', () => {
    expect(computeCostPerGoal({ basis: 'cash', buckets: [bucket(2, spent(5))] }).cents_per_goal).toBe(3); // 2.5
    expect(computeCostPerGoal({ basis: 'cash', buckets: [bucket(3, spent(1000))] }).cents_per_goal).toBe(333); // 333.33
    expect(computeCostPerGoal({ basis: 'cash', buckets: [bucket(2, spent(0))] }).cents_per_goal).toBe(0);
  });

  it('is unavailable without costed buckets or without goals in them', () => {
    expect(computeCostPerGoal({ basis: 'cash', buckets: [] }).cents_per_goal).toBeNull();
    expect(computeCostPerGoal({ basis: 'cash', buckets: [bucket(5)] }).cents_per_goal).toBeNull();
    expect(computeCostPerGoal({ basis: 'cash', buckets: [bucket(0, spent(100)), bucket(5)] }).cents_per_goal).toBeNull();
  });
});
