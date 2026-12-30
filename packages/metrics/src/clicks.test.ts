import { describe, expect, it } from 'vitest';
import { computeClickRatios, summarizeClicks } from './clicks';

const row = (edge_clicks: number, origin_arrivals: number, carry_hits = 0, shared_touches = 0) => ({
  edge_clicks,
  origin_arrivals,
  carry_hits,
  shared_touches,
});

describe('summarizeClicks', () => {
  it('sums every count on its own', () => {
    expect(summarizeClicks([row(100, 0, 7, 1), row(0, 40, 5, 2)])).toEqual({ ...row(100, 40, 12, 3), click_origin_mode: 'mixed' });
  });

  it('does not let carry-only or shared rows change the origin mode', () => {
    expect(summarizeClicks([row(100, 0), row(0, 0, 5, 2)]).click_origin_mode).toBe('edge');
    expect(summarizeClicks([row(0, 1)]).click_origin_mode).toBe('origin');
    expect(summarizeClicks([row(0, 0, 5, 2)]).click_origin_mode).toBe('none');
    expect(summarizeClicks([])).toEqual({ ...row(0, 0), click_origin_mode: 'none' });
  });
});

describe('computeClickRatios', () => {
  const known = { started: 30, impressions: 4000, cost_cents: 5000 };
  const none = { cpc_cents: null, ctr: null, click_to_start: null };

  it('divides by the clicks of the only origin', () => {
    const expected = { cpc_cents: 50, ctr: 0.025, click_to_start: 0.3 };
    expect(computeClickRatios({ edge_clicks: 100, origin_arrivals: 0, ...known })).toEqual(expected);
    expect(computeClickRatios({ edge_clicks: 0, origin_arrivals: 100, ...known })).toEqual(expected);
  });

  it('has no ratios for a mixed or unclicked row', () => {
    expect(computeClickRatios({ edge_clicks: 100, origin_arrivals: 1, ...known })).toEqual(none);
    expect(computeClickRatios({ edge_clicks: 0, origin_arrivals: 0, ...known })).toEqual(none);
  });

  it('keeps unavailable inputs unavailable and real zeros zero', () => {
    const edge = { edge_clicks: 100, origin_arrivals: 0 };
    expect(computeClickRatios({ ...edge, started: null, impressions: null, cost_cents: null })).toEqual(none);
    expect(computeClickRatios({ ...edge, started: 0, impressions: 0, cost_cents: 0 })).toEqual({
      cpc_cents: 0,
      ctr: null,
      click_to_start: 0,
    });
  });

  it('rounds the cost per click half up', () => {
    const cpc = (cost_cents: number, edge_clicks: number) =>
      computeClickRatios({ ...known, edge_clicks, origin_arrivals: 0, cost_cents }).cpc_cents;
    expect(cpc(5, 2)).toBe(3); // 2.5
    expect(cpc(100, 3)).toBe(33); // 33.3
  });
});
