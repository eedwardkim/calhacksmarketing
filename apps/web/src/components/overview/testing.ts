import type { AttributionSummaryRow, FunnelStep, OverviewDto } from '@waggle/contracts/dtos';
import type { OverviewData } from './overview-screen';

// Test support. Both shapes follow the golden tenants: other stages, time zone and currency, and no shared ids.

const PROVENANCE: ['first_party'] = ['first_party'];
const step = (stage_key: string, label: string, position: number, count: number | null, rate_from_previous: number | null): FunnelStep => ({
  stage_key, label, position, count, rate_from_previous, provenance: PROVENANCE,
});

export const creditRow = (label: string, first: number | null, last: number | null, overrides: Partial<AttributionSummaryRow> = {}): AttributionSummaryRow => ({
  credit_kind: 'attributed', source_bucket_id: '01940000-0000-7000-8004-000000000001', label,
  first_touch_credit_micros: first === null ? null : first * 1_000_000, last_touch_credit_micros: last === null ? null : last * 1_000_000,
  mixed_integrity: false, model_sensitive: false, provenance: PROVENANCE, ...overrides,
});
const residual = (first: number | null, last: number | null) => creditRow('Unattributed', first, last, { credit_kind: 'unattributed', source_bucket_id: null });

export const dollarOverview: OverviewData = {
  overview: {
    program_id: '01940000-0000-7000-8002-000000000001',
    generated_at: '2026-10-03T12:00:00.000Z',
    timezone: 'America/Los_Angeles',
    currency: 'USD',
    window_days: 30,
    goal_stage_key: 'submitted',
    headline: 'Submitted: 1,204 so far.',
    now: {
      edge_clicks: 5200, origin_arrivals: 1300, click_origin_mode: 'mixed', carry_hits: 7, goal_conversions: 1204,
      last_event_at: '2026-10-03T10:00:00.000Z', provenance: PROVENANCE,
    },
    funnel: [step('started', 'Started', 2, 2408, null), step('submitted', 'Submitted', 3, 1204, 0.5), step('checked_in', 'Checked in', 4, null, null)],
    attribution: [creditRow('Campus posters', 700, 350, { model_sensitive: true, mixed_integrity: true }), residual(504, 854)],
    cost: {
      status: 'uncosted', cash_cents: null, labor_cents: null, in_kind_cents: null, loaded_cents: null, currency: 'USD',
      partial_cost: false, actual_partial: false,
    },
    data_health: {
      reconciliation: { status: 'warn', suppressed: false, origin_active: 1230, core_active: 1204, delta_pct: 2.1138 },
      unknown_new_refs: 5, registry_snapshot_age_s: null, default_partition_rows: null, platform_data_expires_at: '2026-11-01T08:00:00.000Z',
    },
  },
  goals: [{ value: 'started', label: 'Started' }, { value: 'submitted', label: 'Submitted' }, { value: 'checked_in', label: 'Checked in' }],
  unknownGoal: false,
  run: { asOf: '2026-10-03T09:30:00.000Z', isStale: false },
  contacts: null,
  partners: null,
};

export const euroOverview: OverviewData = {
  overview: {
    ...dollarOverview.overview,
    program_id: '01940000-0000-7001-8002-000000000001',
    timezone: 'Europe/Berlin',
    currency: 'EUR',
    cost: { ...dollarOverview.overview.cost, currency: 'EUR' },
    goal_stage_key: 'purchased',
    headline: 'Purchased: not shown yet, because the group is too small.',
    now: { edge_clicks: 0, origin_arrivals: 0, click_origin_mode: 'none', carry_hits: 0, goal_conversions: null, last_event_at: null, provenance: PROVENANCE },
    funnel: [step('rsvp_created', 'RSVP created', 1, null, null), step('purchased', 'Purchased', 2, null, null)],
    attribution: [creditRow('Newsletter', null, null, { source_bucket_id: '01940000-0000-7001-8004-000000000001' }), residual(null, null)],
    data_health: {
      reconciliation: { status: 'hide', suppressed: true, reason: 'small_sample', origin_active: null, core_active: null, delta_pct: null },
      unknown_new_refs: 0, registry_snapshot_age_s: null, default_partition_rows: null, platform_data_expires_at: null,
    },
  },
  goals: [{ value: 'rsvp_created', label: 'RSVP created' }, { value: 'purchased', label: 'Purchased' }],
  unknownGoal: false,
  run: null,
  contacts: null,
  partners: null,
};

export const withOverview = (data: OverviewData, overview: Partial<OverviewDto>): OverviewData => ({ ...data, overview: { ...data.overview, ...overview } });
