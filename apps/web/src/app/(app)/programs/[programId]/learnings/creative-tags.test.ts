import { describe, expect, it } from 'vitest';
import type { ClickRow } from '../../../../api/views/_lib/program';
import { buildDimension } from './creative-tags';

const tag = (id: string) => ({ id, dimension: 'angle' as const, label: id, status: 'active' as const });
const link = (id: string, angle_tag_id: string | null) => ({ id, angle_tag_id, format_tag_id: null });
const credit = (tag_id: string | null, people: number, conversions = people) => ({ dimension: 'angle' as const, tag_id, people, conversions });
const click = (placement_ref_id: string | null, row: Partial<ClickRow>): ClickRow => ({
  source_bucket_id: null, placement_ref_id, click_origin: 'edge_redirect', edge_clicks: 0, origin_arrivals: 0, carry_hits: 0, shared_touches: 0,
  unknown_ref_hits: 0, provenance: ['edge_measured'], ...row,
});
const counts = (credits: Parameters<typeof buildDimension>[4]) =>
  buildDimension('angle', [tag('a'), tag('b'), tag('c')], [link('1', 'a'), link('2', 'b'), link('3', 'c')], [], credits).map(({ conversions }) => conversions);

describe('buildDimension', () => {
  it('adds up the clicks of the tagged links only, each origin for itself', () => {
    const clicks = [click('1', { edge_clicks: 10 }), click('2', { origin_arrivals: 4 }), click('9', { edge_clicks: 500 }), click(null, { edge_clicks: 70 })];
    expect(buildDimension('angle', [tag('a')], [link('1', 'a'), link('2', 'a')], clicks, null)).toEqual([
      { tagId: 'a', label: 'a', deprecated: false, links: 2, clicks: { edge_clicks: 10, origin_arrivals: 4, click_origin_mode: 'mixed' }, conversions: null },
    ]);
  });

  it('lists links without a tag, so that none is missing', () => {
    expect(buildDimension('format', [], [link('1', 'a')], [], null)).toMatchObject([{ tagId: null, label: 'No format tag', links: 1 }]);
  });

  it('goes by people, not by their repeated conversions', () => {
    expect(counts([credit('a', 9, 90), credit('b', 9, 9), credit('c', 10, 30)])).toEqual([
      { count: null, withheld: 'small_sample' }, { count: null, withheld: 'small_sample' }, { count: 30 },
    ]);
  });

  it('hides a second tag when the other table could give a single small one away', () => {
    expect(counts([credit('a', 4), credit('b', 12), credit('c', 40)])).toEqual([
      { count: null, withheld: 'small_sample' }, { count: null, withheld: 'complementary' }, { count: 40 },
    ]);
  });
});
