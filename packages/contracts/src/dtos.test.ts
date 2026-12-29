import { describe, expect, expectTypeOf, it } from 'vitest';
import { BANNED_SOURCE_BUCKET_KEYS } from './constants';
import { CostBreakdownSchema, OverviewReconciliationSchema, ReconciliationResultSchema } from './domain';
import {
  ApiErrorDtoSchema,
  AuditListDtoSchema,
  IncompleteBrowserPageDtoSchema,
  IncompleteRequestDtoSchema,
  IncompleteResponseDtoSchema,
  LinkInspectorDtoSchema,
  LinkRowSchema,
  LinksTableDtoSchema,
  OverviewDtoSchema,
  ReminderRequestDtoSchema,
  ReminderResponseDtoSchema,
  SettingsDtoSchema,
} from './dtos';
import { CONTACT_LEAD_WARMTH_TIERS, SUBJECT_WARMTH_TIERS } from './enums';
import type { CostBreakdown, WarmthInput, WarmthResult } from './domain';
import type { LinkRow } from './dtos';

const ID = '01940000-0000-7000-8000-000000000001';
const NOW = '2026-10-01T12:00:00Z';

const bucket: LinkRow = {
  row_kind: 'source_bucket',
  id: ID,
  parent_id: null,
  label: 'Newsletter',
  channel_group: 'Content',
  ref_code: '7K3QXMT',
  published_form: 'wrapped',
  is_nurture: false,
  status: 'active',
  edge_clicks: 100,
  origin_arrivals: 0,
  click_origin_mode: 'edge',
  carry_hits: 3,
  shared_touches: 1,
  started_conversions: 9,
  first_touch_conversions: 4,
  last_touch_conversions: 5,
  cost_status: 'actual',
  cash_cents: 0,
  loaded_cents: 0,
  partial_cost: false,
  actual_partial: false,
  provenance: ['edge_measured', 'first_party'],
};
const unattributed: LinkRow = {
  ...bucket,
  row_kind: 'unattributed',
  id: null,
  label: 'Unattributed',
  channel_group: null,
  ref_code: null,
  published_form: null,
  status: 'computed',
  edge_clicks: 0,
  click_origin_mode: 'none',
  carry_hits: 0,
  cost_status: 'uncosted',
  cash_cents: null,
  loaded_cents: null,
  provenance: ['first_party'],
};
const row = (overrides: object, base = bucket) => LinkRowSchema.safeParse({ ...base, ...overrides }).success;

const uncosted = {
  status: 'uncosted',
  cash_cents: null,
  labor_cents: null,
  in_kind_cents: null,
  loaded_cents: null,
  currency: 'USD',
  partial_cost: false,
  actual_partial: false,
};

describe('link rows', () => {
  it('keeps an explicit zero cost apart from an unavailable one', () => {
    expect(row({})).toBe(true);
    expect(row({ cost_status: 'uncosted', cash_cents: null, loaded_cents: null })).toBe(true);
    expect(row({ cost_status: 'uncosted' })).toBe(false);
    expect(row({ cost_status: 'uncosted', cash_cents: null })).toBe(false);
    expect(row({ cash_cents: null })).toBe(false);
  });

  it('derives the click origin mode from counts, ignoring carry hits', () => {
    expect(row({ origin_arrivals: 40, click_origin_mode: 'mixed' })).toBe(true);
    expect(row({ origin_arrivals: 40 })).toBe(false);
    expect(row({ edge_clicks: 0, click_origin_mode: 'none' })).toBe(true);
    expect(row({ edge_clicks: 0, origin_arrivals: 2, click_origin_mode: 'origin' })).toBe(true);
  });

  it('allows unavailable denominators but not a missing touch column', () => {
    expect(row({ started_conversions: null, first_touch_conversions: null, last_touch_conversions: null })).toBe(true);
    expect(row({ first_touch_conversions: undefined })).toBe(false);
  });

  it('never lets a computed row look like a bucket or a link', () => {
    expect(row({}, unattributed)).toBe(true);
    expect(row({ row_kind: 'unregistered_link' }, unattributed)).toBe(true);
    expect(row({ id: ID }, unattributed)).toBe(false);
    expect(row({ ref_code: '7K3QXMT' }, unattributed)).toBe(false);
    expect(row({ published_form: 'direct' }, unattributed)).toBe(false);
    expect(row({ status: 'active' }, unattributed)).toBe(false);
  });

  it('requires provenance on every row', () => {
    expect(row({ provenance: [] })).toBe(false);
    expect(row({ provenance: undefined })).toBe(false);
  });

  it('composes into the table and inspector', () => {
    const table = {
      program_id: ID,
      generated_at: NOW,
      timezone: 'UTC',
      currency: 'USD',
      window_days: 30,
      goal_stage_key: 'purchased',
      goal_options: [{ stage_key: 'purchased', label: 'Purchased' }],
      attribution_run_id: null,
      rows: [bucket, unattributed],
    };
    expect(LinksTableDtoSchema.safeParse(table).success).toBe(true);
    expect(LinksTableDtoSchema.safeParse({ ...table, window_days: 14 }).success).toBe(false);
    expect(
      LinkInspectorDtoSchema.safeParse({
        row: bucket,
        destination_url: 'https://origin.example.invalid/',
        short_url: 'https://go.example.invalid/7K3QXMT',
        direct_url: null,
        angle_tag: null,
        format_tag: null,
        manual_note: null,
        last_click_at: NOW,
        last_conversion_sync_at: null,
        funnel: [],
        cost: uncosted,
        link_versions: [],
      }).success,
    ).toBe(true);
  });
});

describe('cost and reconciliation', () => {
  it('ties cents to the cost status', () => {
    const costed = { ...uncosted, status: 'actual', cash_cents: 0, labor_cents: 0, in_kind_cents: 0, loaded_cents: 0 };
    expect(CostBreakdownSchema.safeParse(uncosted).success).toBe(true);
    expect(CostBreakdownSchema.safeParse(costed).success).toBe(true);
    expect(CostBreakdownSchema.safeParse({ ...uncosted, cash_cents: 0 }).success).toBe(false);
    expect(CostBreakdownSchema.safeParse({ ...costed, loaded_cents: null }).success).toBe(false);
    expect(CostBreakdownSchema.safeParse({ ...costed, cash_cents: 1.5 }).success).toBe(false);
  });

  it('makes uncosted cents null in the type, not only at runtime', () => {
    type Uncosted = Extract<CostBreakdown, { status: 'uncosted' }>;
    expectTypeOf<Uncosted['cash_cents']>().toEqualTypeOf<null>();
    expectTypeOf<Uncosted['loaded_cents']>().toEqualTypeOf<null>();
  });

  it('has no percentage without an origin baseline', () => {
    const missing = { status: 'unavailable', origin_active: null, core_active: 3, delta_pct: null };
    expect(ReconciliationResultSchema.safeParse(missing).success).toBe(true);
    expect(ReconciliationResultSchema.safeParse({ ...missing, delta_pct: 0 }).success).toBe(false);
    expect(ReconciliationResultSchema.safeParse({ ...missing, status: 'ok' }).success).toBe(false);
  });

  describe('of the overview', () => {
    const accepts = (value: unknown) => OverviewReconciliationSchema.safeParse(value).success;
    const unavailable = { status: 'unavailable', suppressed: false, origin_active: null, core_active: 12, delta_pct: null };
    const measured = { status: 'hide', suppressed: false, origin_active: 40, core_active: 20, delta_pct: 50 };
    const withheld = { suppressed: true, reason: 'small_sample', origin_active: null, core_active: null, delta_pct: null };

    it('shows the numbers of a group that is large enough', () => {
      expect(accepts(unavailable)).toBe(true);
      for (const status of ['ok', 'warn', 'hide']) expect(accepts({ ...measured, status }), status).toBe(true);
    });

    it('withholds all three numbers of a small group, but keeps its status', () => {
      for (const status of ['unavailable', 'ok', 'warn', 'hide']) expect(accepts({ ...withheld, status }), status).toBe(true);
      expect(accepts({ ...withheld, status: 'suppressed' })).toBe(false);
      expect(accepts({ ...withheld, status: 'ok', reason: undefined })).toBe(false);
    });

    // Any one of the numbers gives the others away, and a zero would be a false count.
    it.each(['origin_active', 'core_active', 'delta_pct'])('rejects a withheld result that still has %s', (name) => {
      for (const value of [0, 3]) expect(accepts({ ...withheld, status: 'hide', [name]: value }), String(value)).toBe(false);
    });

    it('rejects a missing number that is not declared as withheld', () => {
      for (const name of ['origin_active', 'core_active', 'delta_pct']) expect(accepts({ ...measured, [name]: null }), name).toBe(false);
      expect(accepts({ ...unavailable, core_active: null })).toBe(false);
      expect(accepts({ ...unavailable, delta_pct: 0 })).toBe(false);
      expect(accepts({ ...measured, reason: 'small_sample' })).toBe(false);
    });

    it('always says whether it is withheld', () => {
      for (const value of [unavailable, measured, { ...withheld, status: 'ok' }]) expect(accepts({ ...value, suppressed: undefined })).toBe(false);
    });
  });

  it('shows both touch views in the overview', () => {
    const credit = {
      credit_kind: 'unattributed',
      source_bucket_id: null,
      label: 'Unattributed',
      first_touch_credit_micros: 2_000_000,
      last_touch_credit_micros: null,
      mixed_integrity: false,
      model_sensitive: false,
      provenance: ['first_party'],
    };
    const overview = {
      program_id: ID,
      generated_at: NOW,
      timezone: 'UTC',
      currency: 'USD',
      window_days: 30,
      goal_stage_key: null,
      headline: 'No conversions yet',
      now: {
        edge_clicks: 1,
        origin_arrivals: 1,
        click_origin_mode: 'mixed',
        carry_hits: 0,
        goal_conversions: null,
        last_event_at: null,
        provenance: ['edge_measured', 'origin_measured'],
      },
      funnel: [],
      attribution: [credit],
      cost: uncosted,
      data_health: {
        reconciliation: { status: 'unavailable', suppressed: false, origin_active: null, core_active: 12, delta_pct: null },
        unknown_new_refs: null,
        registry_snapshot_age_s: null,
        default_partition_rows: null,
        platform_data_expires_at: null,
      },
    };
    expect(OverviewDtoSchema.safeParse(overview).success).toBe(true);
    expect(OverviewDtoSchema.safeParse({ ...overview, attribution: [{ ...credit, source_bucket_id: ID }] }).success).toBe(false);
    expect(
      OverviewDtoSchema.safeParse({ ...overview, now: { ...overview.now, click_origin_mode: 'edge' } }).success,
    ).toBe(false);
    const undeclared = { status: 'unavailable', origin_active: null, core_active: 3, delta_pct: null };
    expect(
      OverviewDtoSchema.safeParse({ ...overview, data_health: { ...overview.data_health, reconciliation: undeclared } }).success,
    ).toBe(false);
  });
});

describe('incomplete', () => {
  const person = {
    email: 'person@example.invalid',
    stage_key: 'started',
    completed_section_keys: ['profile'],
    total_sections: 4,
    furthest_section_label: 'Profile',
    last_active_at_hour: '2026-10-01T12:00:00Z',
    idle_hours: 50,
  };
  const pseudonym = { identity_namespace: 'origin.users', external_subject_id: 'v1_abc' };
  const origin = { items: [{ ...pseudonym, ...person }], next_cursor: null, snapshot_at: NOW, total_incomplete_estimate: 1 };
  const browserItem = {
    ...person,
    source_bucket_key: 'newsletter',
    source_bucket_label: 'Newsletter',
    attribution_label: 'Last touch',
    warmth_tier: 'stalled_deep',
  };
  const page = (item: object) =>
    IncompleteBrowserPageDtoSchema.safeParse({
      items: [item],
      next_cursor: null,
      snapshot_at: NOW,
      loaded_count: 1,
      total_incomplete_estimate: null,
      is_partial_scan: false,
    }).success;

  it('carries the pseudonymous join key from the origin only', () => {
    expect(IncompleteResponseDtoSchema.safeParse(origin).success).toBe(true);
    expect(IncompleteResponseDtoSchema.safeParse({ ...origin, items: [person] }).success).toBe(false);
    expect(page(browserItem)).toBe(true);
    expect(page({ ...browserItem, external_subject_id: 'v1_abc' })).toBe(false);
    expect(page({ ...browserItem, identity_namespace: 'origin.users' })).toBe(false);
  });

  it('truncates activity to the hour', () => {
    const items = [{ ...pseudonym, ...person, last_active_at_hour: '2026-10-01T12:30:00Z' }];
    expect(IncompleteResponseDtoSchema.safeParse({ ...origin, items }).success).toBe(false);
  });

  it('represents Unattributed people without inventing a bucket', () => {
    const residual = { source_bucket_label: null, attribution_label: 'Unattributed' };
    expect(page({ ...browserItem, ...residual, source_bucket_key: null })).toBe(true);
    for (const source_bucket_key of [...BANNED_SOURCE_BUCKET_KEYS, 'Unattributed', 'unregistered-link', 'SITE-Origin_Unknown', 'site-origin-unknown', ' direct ']) {
      expect(page({ ...browserItem, ...residual, source_bucket_key }), source_bucket_key).toBe(false);
    }
    expect(page({ ...browserItem, source_bucket_key: 'direct-mail' })).toBe(true);
  });

  it('accepts subject warmth tiers only, never those of a contact lead', () => {
    // Spelled out because the slugs are frozen (V3 §7.3).
    expect(SUBJECT_WARMTH_TIERS).toEqual(['terminal', 'stalled_deep', 'stalled_early', 'active_deep', 'active_early', 'account_only']);
    expect(CONTACT_LEAD_WARMTH_TIERS).toEqual(['unsubscribed_suppressed', 'warm', 'cool_dormant', 'cold', 'unobservable']);
    expectTypeOf<WarmthResult['tier']>().toEqualTypeOf<(typeof SUBJECT_WARMTH_TIERS)[number] | (typeof CONTACT_LEAD_WARMTH_TIERS)[number]>();
    expectTypeOf<WarmthInput['cookie_tracking_enabled']>().toEqualTypeOf<boolean>();
    for (const warmth_tier of [...SUBJECT_WARMTH_TIERS, null]) expect(page({ ...browserItem, warmth_tier }), String(warmth_tier)).toBe(true);
    for (const warmth_tier of [...CONTACT_LEAD_WARMTH_TIERS, 'hot', '']) expect(page({ ...browserItem, warmth_tier }), warmth_tier).toBe(false);
  });

  it('applies the default limit and rejects subject and source filters', () => {
    expect(IncompleteRequestDtoSchema.parse({})).toEqual({ limit: 50 });
    expect(IncompleteRequestDtoSchema.safeParse({ limit: 101 }).success).toBe(false);
    for (const filter of ['subject_id', 'subject_ids', 'source_bucket', 'placement_ref', 'campaign', 'utm_source']) {
      expect(IncompleteRequestDtoSchema.safeParse({ [filter]: 'x' }).success, filter).toBe(false);
    }
  });
});

describe('reminders', () => {
  const request = {
    idempotency_key: ID,
    dry_run: true,
    template_key: 'deadline',
    holdout_percent: 20,
    is_final_deadline: false,
    campaign_key: 'deadline_week',
    max_recipients: 2000,
  };
  const ok = (overrides: object) => ReminderRequestDtoSchema.safeParse({ ...request, ...overrides }).success;

  it('bounds holdout and recipients, and forbids a holdout on the final deadline', () => {
    expect(ok({})).toBe(true);
    expect(ok({ holdout_percent: 21 })).toBe(false);
    expect(ok({ max_recipients: 0 })).toBe(false);
    expect(ok({ max_recipients: 2001 })).toBe(false);
    expect(ok({ is_final_deadline: true })).toBe(false);
    expect(ok({ is_final_deadline: true, holdout_percent: 0 })).toBe(true);
    expect(ok({ emails: [] })).toBe(false);
  });

  it('describes the response counts', () => {
    const counts = {
      eligible: 10,
      skipped_cooldown: 1,
      skipped_cap: 0,
      skipped_opted_out: 0,
      skipped_terminal: 0,
      holdout_assigned: 2,
      queued_for_send: 7,
    };
    const response = { run_id: ID, idempotency_key: ID, dry_run: false, status: 'queued', counts, reason_code: null };
    expect(ReminderResponseDtoSchema.safeParse(response).success).toBe(true);
    expect(ReminderResponseDtoSchema.safeParse({ ...response, status: 'sent' }).success).toBe(false);
  });
});

describe('settings, audit and errors', () => {
  const program = {
    id: ID,
    slug: 'summit-2027',
    name: 'Summit 2027',
    series_key: null,
    timezone: 'America/New_York',
    currency: 'USD',
    default_labor_rate_cents: null,
    privacy_mode: 'M1',
    cookie_mode: 'off',
    allow_bare_fallback: true,
    current_state: 'open',
    review_window_active: false,
    decision_blindness_enabled: false,
    audience_age_policy: 'adult_18_plus',
    privacy_policy_approved_at: null,
    privacy_policy_version: null,
    program_end_at: null,
  };
  const apiKey = {
    id: ID,
    program_id: null,
    connector_id: ID,
    key_prefix: 'ab12cd34',
    scope: 'ingest',
    last_four: 'wxyz',
    expires_at: null,
    revoked_at: null,
    created_at: NOW,
  };
  const role = { user_id: ID, program_id: null, role: 'outreach', can_export_contacts: true };
  const settings = {
    organization: { id: ID, slug: 'acme', name: 'Acme', status: 'active' },
    programs: [program],
    connections: [],
    api_keys: [apiKey],
    role_assignments: [role],
  };
  const ok = (overrides: object) => SettingsDtoSchema.safeParse({ ...settings, ...overrides }).success;

  it('exposes at most the last four characters of a secret', () => {
    expect(ok({})).toBe(true);
    expect(ok({ api_keys: [{ ...apiKey, last_four: 'vwxyz' }] })).toBe(false);
    for (const field of ['key_hash', 'signing_secret_enc', 'token']) {
      expect(ok({ api_keys: [{ ...apiKey, [field]: 'x' }] }), field).toBe(false);
    }
  });

  it('enforces the privacy and cookie mode combinations of the database', () => {
    const mode = (overrides: object) => ok({ programs: [{ ...program, ...overrides }] });
    expect(mode({ privacy_mode: 'M2', cookie_mode: 'on' })).toBe(true);
    expect(mode({ privacy_mode: 'M2', cookie_mode: 'off' })).toBe(false);
    expect(mode({ privacy_mode: 'M1', cookie_mode: 'consent_gated' })).toBe(false);
    expect(mode({ audience_age_policy: 'under_18_forced_m0' })).toBe(false);
    expect(mode({ audience_age_policy: 'under_18_forced_m0', privacy_mode: 'M0' })).toBe(true);
  });

  it('forbids export rights on a reviewer', () => {
    expect(ok({ role_assignments: [{ ...role, role: 'reviewer' }] })).toBe(false);
  });

  it('validates audit entries and error bodies', () => {
    const entry = {
      id: ID,
      actor_type: 'user',
      actor_user_id: ID,
      actor_api_key_id: null,
      action: 'cost.superseded',
      target_type: 'cost_entry',
      target_id: ID,
      row_count: null,
      reason: null,
      metadata: { replaced: 1 },
      created_at: NOW,
    };
    expect(AuditListDtoSchema.safeParse({ items: [entry], next_cursor: null }).success).toBe(true);
    expect(AuditListDtoSchema.safeParse({ items: [{ ...entry, action: 'login' }], next_cursor: null }).success).toBe(false);
    const error = { code: 'review_window_active', message: 'Review is in progress', request_id: null };
    expect(ApiErrorDtoSchema.safeParse({ error }).success).toBe(true);
    expect(ApiErrorDtoSchema.safeParse({ error: { ...error, stack: 'x' } }).success).toBe(false);
  });
});
