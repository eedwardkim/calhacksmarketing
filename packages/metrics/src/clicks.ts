import { clickOriginModeOf, type ClickOriginMode } from '@waggle/contracts';

export interface ClickCounts {
  edge_clicks: number;
  origin_arrivals: number;
  carry_hits: number;
  shared_touches: number;
}

/** The two origins are never added to each other, and carry hits never join either of them (V3 §3.4). */
export function summarizeClicks(rows: readonly ClickCounts[]): ClickCounts & { click_origin_mode: ClickOriginMode } {
  const sum: ClickCounts = { edge_clicks: 0, origin_arrivals: 0, carry_hits: 0, shared_touches: 0 };
  for (const row of rows) {
    sum.edge_clicks += row.edge_clicks;
    sum.origin_arrivals += row.origin_arrivals;
    sum.carry_hits += row.carry_hits;
    sum.shared_touches += row.shared_touches;
  }
  return { ...sum, click_origin_mode: clickOriginModeOf(sum.edge_clicks, sum.origin_arrivals) };
}

/** Ratios need one click origin, so a mixed or unclicked row has none (V3 §7.2). */
export function computeClickRatios(input: {
  edge_clicks: number;
  origin_arrivals: number;
  started: number | null;
  impressions: number | null;
  cost_cents: number | null;
}): { cpc_cents: number | null; ctr: number | null; click_to_start: number | null } {
  const mode = clickOriginModeOf(input.edge_clicks, input.origin_arrivals);
  if (mode === 'mixed' || mode === 'none') return { cpc_cents: null, ctr: null, click_to_start: null };

  const clicks = mode === 'edge' ? input.edge_clicks : input.origin_arrivals;
  return {
    cpc_cents: input.cost_cents === null ? null : Math.round(input.cost_cents / clicks),
    ctr: input.impressions ? clicks / input.impressions : null,
    click_to_start: input.started === null ? null : input.started / clicks,
  };
}
