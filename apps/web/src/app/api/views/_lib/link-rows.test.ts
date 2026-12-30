import type { CostEntry } from '@waggle/contracts/domain';
import type { LinkRow } from '@waggle/contracts/dtos';
import { computeClickRatios } from '@waggle/metrics';
import { v7 as uuidv7 } from 'uuid';
import { describe, expect, it } from 'vitest';
import { buildLinkRows, type LinkRowsInput } from './link-rows';
import type { BucketRow, ClickRow, CreditRow, PlacementRow, ProgramContext, StageRow } from './program';

const PROGRAM_ID = uuidv7();
const STARTED = { id: uuidv7(), key: 'started' } as StageRow;
const GOAL = { id: uuidv7(), key: 'ordered' } as StageRow;
const RUN: ProgramContext['run'] = { id: uuidv7(), windowDays: 30 };

const bucket = (name: string, extra: Partial<BucketRow> = {}): BucketRow => ({ id: uuidv7(), name, channel_group: 'Social', is_nurture_default: false, ...extra });
const [A, B] = [bucket('A'), bucket('B')];
const placement = (parent: BucketRow, label: string, extra: Partial<PlacementRow> = {}): PlacementRow => ({
  id: uuidv7(), source_bucket_id: parent.id, label, ref_code: '7K3QXMT', published_form: 'wrapped', is_nurture: false, is_universal_default: false,
  status: 'active', ...extra,
});
const [A1, A2, B1] = [placement(A, 'A1'), placement(A, 'A2', { status: 'retired', ref_code: '4M9TZCY' }), placement(B, 'B1', { ref_code: 'X2V8RD2' })];

const click = (target: PlacementRow | null, click_origin: ClickRow['click_origin'], extra: Partial<ClickRow> = {}): ClickRow => ({
  source_bucket_id: target?.source_bucket_id ?? null, placement_ref_id: target?.id ?? null, click_origin, edge_clicks: 0, origin_arrivals: 0, carry_hits: 0,
  shared_touches: 0, unknown_ref_hits: 0, provenance: ['edge_measured'], ...extra,
});
const residual = (credit_kind: CreditRow['credit_kind'], view: CreditRow['view'], conversions: number, extra: Partial<CreditRow> = {}): CreditRow => ({
  stage_id: GOAL.id, view, credit_kind, source_bucket_id: null, placement_ref_id: null, click_origin: 'none', utm_source: null, utm_medium: null,
  conversions, ...extra,
});
const credit = (target: PlacementRow, view: CreditRow['view'], conversions: number, extra: Partial<CreditRow> = {}) =>
  residual('attributed', view, conversions, { source_bucket_id: target.source_bucket_id, placement_ref_id: target.id, click_origin: 'edge_redirect', ...extra });

type Scope = Partial<Pick<CostEntry, 'scope_kind' | 'source_bucket_id' | 'placement_ref_id' | 'campaign_id' | 'drop_key'>>;
const cost = (scope: Scope, cash_cents: number, extra: Partial<CostEntry> = {}) =>
  ({
    id: uuidv7(), org_id: uuidv7(), program_id: PROGRAM_ID, source_bucket_id: null, placement_ref_id: null, campaign_id: null, drop_key: null,
    period_start: '2026-10-01', period_end: '2026-10-31', entry_kind: 'actual', allocation_mode: 'additive', replaces_preset: false, cash_cents,
    labor_minutes: 0, labor_rate_cents_snapshot: null, in_kind_cents: 0, loaded_cents: cash_cents, currency: 'USD', status: 'active',
    superseded_by_id: null, provenance: 'client_supplied', ...scope, ...extra,
  }) as CostEntry;
const OF_A: Scope = { scope_kind: 'source_bucket', source_bucket_id: A.id };
const OF_B: Scope = { scope_kind: 'source_bucket', source_bucket_id: B.id };
const OF_B1: Scope = { scope_kind: 'placement_ref', placement_ref_id: B1.id };
const OVERHEAD: Scope = { scope_kind: 'shared_overhead', drop_key: 'tooling' };

function build(input: Partial<Omit<LinkRowsInput, 'context'>> = {}, run = RUN) {
  const context: ProgramContext = {
    orgId: uuidv7(), program: { id: PROGRAM_ID, timezone: 'UTC', currency: 'USD' }, stages: [STARTED, GOAL], goal: GOAL, started: STARTED, run,
    conversionProvenance: ['first_party'],
  };
  const rows = buildLinkRows({ context, buckets: [A, B], placements: [A1, A2, B1], clicks: [], credits: [], costs: [], ...input });
  const row = (label: string): LinkRow => {
    const found = rows.filter((candidate) => candidate.label === label);
    expect(found).toHaveLength(1);
    return found[0] as LinkRow;
  };
  return { rows, row };
}

describe('which rows there are', () => {
  const credits = [
    residual('unregistered_utm', 'last_touch', 2, { utm_source: 'forum', utm_medium: 'post' }),
    residual('unregistered_utm', 'last_touch', 1, { utm_source: 'zine', utm_medium: 'print' }),
    residual('relay_origin_unknown', 'last_touch', 4),
    residual('unattributed', 'last_touch', 8),
    credit(A1, 'last_touch', 16),
  ];

  it('has one row per placement, then each unregistered link, then Unattributed, then the total', () => {
    const { rows, row } = build({ credits });
    expect(rows.map(({ row_kind, label }) => (row_kind === 'unregistered_link' ? row_kind : label))).toEqual([
      'A', 'A1', 'A2', 'B', 'B1', 'unregistered_link', 'unregistered_link', 'Site origin unknown', 'Unattributed', 'Total',
    ]);
    expect(row('A2').status).toBe('retired');
    expect(rows.filter((candidate) => candidate.row_kind === 'placement_ref').map(({ parent_id }) => parent_id)).toEqual([A.id, A.id, B.id]);
    const unregistered = rows.filter((candidate) => candidate.row_kind === 'unregistered_link');
    expect(unregistered.map(({ label, last_touch_conversions }) => [/forum.*post|zine.*print/.exec(label)?.[0], last_touch_conversions])).toEqual([
      ['forum / post', 2], ['zine / print', 1],
    ]);
  });

  it('counts every conversion in exactly one bucket or computed row', () => {
    const { rows, row } = build({ credits });
    const parts = rows.filter(({ row_kind }) => row_kind !== 'placement_ref' && row_kind !== 'total');
    expect(parts.reduce((sum, part) => sum + (part.last_touch_conversions ?? 0), 0)).toBe(31);
    expect(row('Total').last_touch_conversions).toBe(31);
    expect(row('Unattributed')).toMatchObject({ row_kind: 'unattributed', id: null, status: 'computed', last_touch_conversions: 8 });
  });

  it('shows Unattributed as a measured zero, even without any data', () => {
    expect(build().rows.slice(-2)).toMatchObject([
      { row_kind: 'unattributed', first_touch_conversions: 0, last_touch_conversions: 0 },
      { row_kind: 'total', first_touch_conversions: 0, last_touch_conversions: 0 },
    ]);
  });
});

describe('conversion columns', () => {
  it('keeps first and last touch apart and counts only the goal', () => {
    const { row } = build({
      credits: [
        credit(A1, 'first_touch', 5), credit(B1, 'last_touch', 5), credit(A1, 'last_touch', 7, { stage_id: STARTED.id }),
        credit(A1, 'first_touch', 9, { stage_id: STARTED.id }), credit(A1, 'last_touch', 3, { stage_id: uuidv7() }),
      ],
    });
    for (const label of ['A', 'A1']) expect(row(label)).toMatchObject({ first_touch_conversions: 5, last_touch_conversions: 0, started_conversions: 7 });
    for (const label of ['B', 'B1']) expect(row(label)).toMatchObject({ first_touch_conversions: 0, last_touch_conversions: 5, started_conversions: 0 });
    expect(row('Total')).toMatchObject({ first_touch_conversions: 5, last_touch_conversions: 5, started_conversions: 7 });
  });

  it('is unavailable instead of zero before the first attribution run', () => {
    for (const candidate of build({}, null).rows) {
      expect(candidate).toMatchObject({ started_conversions: null, first_touch_conversions: null, last_touch_conversions: null });
    }
  });
});

describe('click columns', () => {
  const EDGE = click(A1, 'edge_redirect', { edge_clicks: 100, shared_touches: 2 });
  const ORIGIN = click(A2, 'origin_arrival', { origin_arrivals: 40, carry_hits: 6, provenance: ['origin_measured'] });
  const CARRY = click(A1, 'none', { carry_hits: 5, provenance: ['first_party'] });

  it.each([
    { name: 'edge', clicks: [EDGE], shown: [100, 0, 0] },
    { name: 'origin', clicks: [ORIGIN], shown: [0, 40, 6] },
    { name: 'none', clicks: [CARRY], shown: [0, 0, 5] },
    { name: 'edge', clicks: [EDGE, CARRY], shown: [100, 0, 5] },
    { name: 'mixed', clicks: [EDGE, ORIGIN, CARRY], shown: [100, 40, 11] },
  ] as const)('$name: $shown as edge clicks, origin arrivals and carry hits', ({ name, clicks, shown }) => {
    const { row } = build({ clicks });
    for (const label of ['A', 'Total']) {
      const { edge_clicks, origin_arrivals, carry_hits, click_origin_mode } = row(label);
      expect([click_origin_mode, edge_clicks, origin_arrivals, carry_hits]).toEqual([name, ...shown]);
      const ratios = computeClickRatios({ edge_clicks, origin_arrivals, started: 10, impressions: 1000, cost_cents: 5000 });
      const unavailable = name === 'mixed' || name === 'none';
      expect(Object.values(ratios).map((ratio) => ratio === null)).toEqual([unavailable, unavailable, unavailable]);
    }
    expect(row('B')).toMatchObject({ click_origin_mode: 'none', edge_clicks: 0, origin_arrivals: 0 });
  });

  it('splits only a mixed bucket into one row per origin, above its links', () => {
    const credits = [credit(A1, 'last_touch', 3), credit(A2, 'last_touch', 2, { click_origin: 'origin_arrival' }), credit(A1, 'last_touch', 1, { click_origin: 'none' })];
    const { rows } = build({ clicks: [EDGE, ORIGIN, CARRY], credits });
    expect(rows.slice(0, 7).map(({ label, edge_clicks, origin_arrivals, carry_hits, last_touch_conversions }) =>
      [label, edge_clicks, origin_arrivals, carry_hits, last_touch_conversions])).toEqual([
      ['A', 100, 40, 11, 6],
      ['Edge redirect', 100, 0, 0, 3], ['Origin arrival', 0, 40, 6, 2], ['No click tracking', 0, 0, 5, 1],
      ['A1', 100, 0, 5, 4], ['A2', 0, 40, 6, 2],
      ['B', 0, 0, 0, 0],
    ]);
    expect(build({ clicks: [EDGE, CARRY], credits }).rows.some(({ row_kind }) => row_kind === 'origin_segment')).toBe(false);
  });

  it('names every source of a number', () => {
    const { row } = build({ clicks: [EDGE, ORIGIN], costs: [cost(OF_B, 100, { provenance: 'estimated' })] }, null);
    expect(row('A').provenance).toEqual(['edge_measured', 'origin_measured']);
    expect(row('B').provenance).toEqual(['estimated']);
    expect(row('Total').provenance).toEqual(['edge_measured', 'origin_measured', 'estimated']);
  });
});

describe('cost columns', () => {
  const UNCOSTED = { cost_status: 'uncosted', cash_cents: null, loaded_cents: null };

  it('has no cost without entries, never zero', () => {
    for (const candidate of build().rows) expect(candidate).toMatchObject(UNCOSTED);
  });

  it('keeps an explicit zero', () => {
    const { row } = build({ costs: [cost(OF_A, 0)] });
    for (const label of ['A', 'Total']) expect(row(label)).toMatchObject({ cost_status: 'actual', cash_cents: 0, loaded_cents: 0 });
    for (const label of ['B', 'A1', 'Unattributed']) expect(row(label)).toMatchObject(UNCOSTED);
  });

  it('counts the cost of a link in its bucket and in the total', () => {
    const { row } = build({ costs: [cost(OF_B1, 700), cost(OF_A, 1000, { labor_minutes: 90, labor_rate_cents_snapshot: 3000, in_kind_cents: 50, loaded_cents: 5550 })] });
    for (const label of ['B', 'B1']) expect(row(label)).toMatchObject({ cost_status: 'actual', cash_cents: 700, loaded_cents: 700 });
    expect(row('A')).toMatchObject({ cash_cents: 1000, loaded_cents: 5550 });
    expect(row('Total')).toMatchObject({ cash_cents: 1700, loaded_cents: 6250, partial_cost: false });
  });

  it('marks the total as partial while a bucket has no cost', () => {
    expect(build({ costs: [cost(OF_A, 100)] }).row('Total')).toMatchObject({ loaded_cents: 100, partial_cost: true });
  });

  it('leaves shared overhead and campaign costs out of every row, the total included', () => {
    const { rows, row } = build({ costs: [cost(OF_A, 100), cost(OVERHEAD, 9000), cost({ scope_kind: 'campaign', campaign_id: uuidv7() }, 5000)] });
    expect(rows.map(({ loaded_cents }) => loaded_cents).filter((cents) => cents !== null)).toEqual([100, 100]);
    expect(row('Total').loaded_cents).toBe(100);
    for (const candidate of build({ costs: [cost(OVERHEAD, 9000)] }).rows) expect(candidate).toMatchObject(UNCOSTED);
  });
});
