import { describe, expect, it } from 'vitest';
import { buildTableView, groupsOf, parseUtmLabel } from './model';
import { BUCKET_A, BUCKET_B, LINK_A, linkRow, linksTable, mixedTable } from './testing';

const last = { view: 'last', basis: 'loaded' } as const;

describe('buildTableView', () => {
  it('nests segments and placements below their bucket and keeps the residual apart', () => {
    const view = buildTableView(mixedTable(), last);
    expect(view.buckets.map(({ row, segments, placements }) => [row.label, segments.length, placements.map(({ label }) => label)])).toEqual([
      ['Posters', 3, ['Library door']],
      ['Newsletter', 0, ['March issue']],
    ]);
    expect(view.unplaced.map(({ kind }) => kind)).toEqual(['unregistered_link', 'site_origin_unknown']);
    expect(view.unattributed).toMatchObject({ label: 'Unattributed', id: null, qrPlacementId: null, refCode: null });
  });

  it('divides the total cost by the goals of the costed buckets, never by all goals', () => {
    const { total } = buildTableView(mixedTable(), last);
    // 30,000 / 20 goals of the one costed bucket. Dividing by all 104 goals would give 288.
    expect(total).toMatchObject({ costPerGoalCents: 1500, coverage: '(1 of 2 buckets costed)' });
  });

  it.each([
    ['last', 'cash', 500], ['last', 'loaded', 1500], ['first', 'cash', 1000], ['first', 'loaded', 3000],
  ] as const)('uses %s-touch goals and %s cost', (view, basis, expected) => {
    const table = buildTableView(mixedTable(), { view, basis });
    expect(table.total?.costPerGoalCents).toBe(expected);
    expect(table.buckets[0]?.row.costPerGoalCents).toBe(expected);
  });

  it('has no cost per goal without goals, without a cost, or without a run', () => {
    const costed = { cost_status: 'actual', cash_cents: 500, loaded_cents: 500 } as const;
    const costOf = (patch: Parameters<typeof linkRow>[2]) => buildTableView(linksTable([linkRow('source_bucket', 'A', { id: BUCKET_A, ...patch })]), last).buckets[0]?.row;
    expect(costOf({ ...costed, last_touch_conversions: 0 })).toMatchObject({ costPerGoalCents: null, costCents: 500 });
    expect(costOf({ last_touch_conversions: 4 })).toMatchObject({ costPerGoalCents: null, costCents: null });
    expect(costOf(costed)).toMatchObject({ costPerGoalCents: null, goals: null });
  });

  it('keeps an explicit zero cost apart from no cost', () => {
    const table = linksTable([
      linkRow('source_bucket', 'Free', { id: BUCKET_A, last_touch_conversions: 4, cost_status: 'actual', cash_cents: 0, loaded_cents: 0 }),
      linkRow('source_bucket', 'Unknown', { id: BUCKET_B, last_touch_conversions: 4 }),
    ]);
    expect(buildTableView(table, last).buckets.map(({ row }) => row.costPerGoalCents)).toEqual([0, null]);
  });

  it('has no click ratio over mixed origins', () => {
    const [mixed, edge] = buildTableView(mixedTable(), last).buckets;
    expect(mixed?.row).toMatchObject({ edgeClicks: 100, originArrivals: 40, clickMode: 'mixed', cpcCents: null, clickToStart: null });
    expect(mixed?.row.conversion).toBeCloseTo(0.4);
    expect(edge?.row.clickMode).toBe('edge');
  });

  it('compares goals with starts in the last-touch view only', () => {
    expect(buildTableView(mixedTable(), { view: 'first', basis: 'cash' }).buckets[0]?.row.conversion).toBeNull();
  });

  it('offers a QR code for active short links only', () => {
    const [posters, newsletter] = buildTableView(mixedTable(), last).buckets;
    expect(posters?.row.qrPlacementId).toBe(LINK_A);
    expect(posters?.placements[0]?.qrPlacementId).toBe(LINK_A);
    expect(newsletter?.placements[0]?.qrPlacementId).toBeNull();
    const retired = linkRow('placement_ref', 'Old', { id: LINK_A, parent_id: BUCKET_A, ref_code: 'K3M9X2P', published_form: 'wrapped', status: 'retired' });
    const table = linksTable([linkRow('source_bucket', 'A', { id: BUCKET_A }), retired]);
    expect(buildTableView(table, last).buckets[0]?.placements[0]).toMatchObject({ isRetired: true, qrPlacementId: null });
  });

  it('lists each channel group once', () => expect(groupsOf(buildTableView(mixedTable(), last))).toEqual(['Print', 'Email']));
});

describe('parseUtmLabel', () => {
  it.each([
    ['Unregistered link: flyer / print', { source: 'flyer', medium: 'print' }],
    ['Unregistered link: flyer / —', null],
    ['Unregistered link: a / b / c', null],
    ['Posters', null],
  ])('%s', (label, expected) => expect(parseUtmLabel(label)).toEqual(expected));
});
