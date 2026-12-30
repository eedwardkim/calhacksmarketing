import type { LinkInspectorDto, LinkRow, LinksTableDto } from '@waggle/contracts/dtos';
import { clickOriginModeOf, LinksTableDtoSchema } from '@waggle/contracts/dtos';

// Test support. Every table passes the contract schema, so no test can rely on a row the API would never send.

export const BUCKET_A = '01940000-0000-7000-8004-000000000001';
export const BUCKET_B = '01940000-0000-7000-8004-000000000002';
export const LINK_A = '01940000-0000-7000-8006-000000000001';
export const LINK_B = '01940000-0000-7000-8006-000000000002';

export function linkRow(kind: LinkRow['row_kind'], label: string, patch: Partial<LinkRow> = {}): LinkRow {
  const isEntity = kind === 'source_bucket' || kind === 'placement_ref';
  const row: LinkRow = {
    row_kind: kind, id: null, parent_id: null, label, channel_group: null, ref_code: null, published_form: null, is_nurture: false,
    status: isEntity ? 'active' : 'computed', edge_clicks: 0, origin_arrivals: 0, click_origin_mode: 'none', carry_hits: 0, shared_touches: 0,
    started_conversions: null, first_touch_conversions: null, last_touch_conversions: null, cost_status: 'uncosted', cash_cents: null, loaded_cents: null,
    partial_cost: false, actual_partial: false, provenance: ['first_party'], ...patch,
  };
  return { ...row, click_origin_mode: clickOriginModeOf(row.edge_clicks, row.origin_arrivals) };
}

export function linksTable(rows: LinkRow[], patch: Partial<LinksTableDto> = {}): LinksTableDto {
  return LinksTableDtoSchema.parse({
    program_id: '01940000-0000-7000-8002-000000000001', generated_at: '2026-10-03T12:00:00.000Z', timezone: 'America/Los_Angeles', currency: 'USD', window_days: 30,
    goal_stage_key: 'submitted', goal_options: [{ stage_key: 'submitted', label: 'Submitted' }], attribution_run_id: '01940000-0000-7000-8009-000000000001',
    rows, ...patch,
  });
}

/** Bucket A is mixed and costed, bucket B has most of the goals and no cost. */
export const mixedTable = (): LinksTableDto =>
  linksTable([
    linkRow('source_bucket', 'Posters', {
      id: BUCKET_A, channel_group: 'Print', ref_code: 'K3M9X2P', published_form: 'both', edge_clicks: 100, origin_arrivals: 40, started_conversions: 50,
      first_touch_conversions: 10, last_touch_conversions: 20, cost_status: 'actual', cash_cents: 10_000, loaded_cents: 30_000,
    }),
    linkRow('origin_segment', 'Edge redirect', { parent_id: BUCKET_A, edge_clicks: 100 }),
    linkRow('origin_segment', 'Origin arrival', { parent_id: BUCKET_A, origin_arrivals: 40 }),
    linkRow('origin_segment', 'No click tracking', { parent_id: BUCKET_A }),
    linkRow('placement_ref', 'Library door', {
      id: LINK_A, parent_id: BUCKET_A, ref_code: 'K3M9X2P', published_form: 'both', edge_clicks: 100, origin_arrivals: 40, started_conversions: 50,
      first_touch_conversions: 10, last_touch_conversions: 20,
    }),
    linkRow('source_bucket', 'Newsletter', {
      id: BUCKET_B, channel_group: 'Email', edge_clicks: 7, started_conversions: 100, first_touch_conversions: 90, last_touch_conversions: 80,
    }),
    linkRow('placement_ref', 'March issue', { id: LINK_B, parent_id: BUCKET_B, ref_code: 'P2X9M3K', published_form: 'direct', edge_clicks: 0 }),
    linkRow('unregistered_link', 'Unregistered link: flyer / print', { origin_arrivals: 3 }),
    linkRow('site_origin_unknown', 'Site origin unknown', { origin_arrivals: 2 }),
    linkRow('unattributed', 'Unattributed', { started_conversions: 5, first_touch_conversions: 4, last_touch_conversions: 4 }),
    linkRow('total', 'Total', {
      edge_clicks: 107, origin_arrivals: 45, started_conversions: 155, first_touch_conversions: 104, last_touch_conversions: 104, cost_status: 'actual',
      cash_cents: 10_000, loaded_cents: 30_000,
    }),
  ]);

export const inspectorDetails = (row: LinkRow, patch: Partial<LinkInspectorDto> = {}): LinkInspectorDto => ({
  row, destination_url: 'https://apply.example.invalid/start', short_url: 'https://go.example.invalid/K3M9X2P', direct_url: null, angle_tag: null, format_tag: null,
  manual_note: 'Two boxes were reprinted', last_click_at: '2026-10-03T10:00:00.000Z', last_conversion_sync_at: null,
  funnel: [{ stage_key: 'started', label: 'Started', position: 1, count: 50, rate_from_previous: null, provenance: ['first_party'] }],
  link_versions: [
    { id: '01940000-0000-7000-8007-000000000001', version: 1, destination_url: 'https://apply.example.invalid/start', effective_from: '2026-10-01T10:00:00.000Z', effective_to: null },
  ],
  cost: {
    status: 'actual', cash_cents: 10_000, labor_cents: 15_000, in_kind_cents: 5000, loaded_cents: 30_000, currency: 'USD', partial_cost: false, actual_partial: false,
  },
  ...patch,
});
