import { z } from 'zod';
import {
  ATTRIBUTION_WINDOW_DAYS_ALLOWED,
  BANNED_SOURCE_BUCKET_KEYS,
  INCOMPLETE_LIMIT_DEFAULT,
  INCOMPLETE_LIMIT_MAX,
  INCOMPLETE_PAGE_MAX,
  INCOMPLETE_SCAN_MAX,
  REMINDER_HOLDOUT_MAX_PCT,
  REMINDER_MAX_RECIPIENTS,
} from './constants';
import { CostBreakdownSchema, OverviewReconciliationSchema } from './domain';
import {
  ActorTypeSchema,
  ApiKeyScopeSchema,
  AudienceAgePolicySchema,
  AuditActionSchema,
  ClickOriginModeSchema,
  ConnectionStatusSchema,
  ConnectionTestStatusSchema,
  CookieModeSchema,
  CostStatusSchema,
  CreditKindSchema,
  OrganizationStatusSchema,
  PrivacyModeSchema,
  ProgramStateSchema,
  ProvenanceSchema,
  PublishedFormSchema,
  ReminderStatusSchema,
  RoleSchema,
  SubjectWarmthTierSchema,
} from './enums';
import type { ClickOriginMode } from './enums';
import { ExternalSubjectIdSchema, IdentityNamespaceSchema } from './ingest';
import { ConnectorCapabilityManifestSchema } from './manifest';
import {
  CentsSchema,
  CountSchema,
  CurrencySchema,
  HttpsUrlSchema,
  IanaTimezoneSchema,
  Iso8601Schema,
  Iso8601UtcHourSchema,
  Ref7Schema,
  UuidSchema,
} from './primitives';

export * from './kv';
export * from './manifest';
export * from './ingest';
export * from './registry';

const ProvenanceListSchema = z.array(ProvenanceSchema).min(1);
const WindowDaysSchema = z.literal([...ATTRIBUTION_WINDOW_DAYS_ALLOWED]);

// --- Links (§2.2, §3.4, §7.2)

/** The computed kinds are rows, never source buckets: they have no id, no link and no QR code. */
export const LINK_ROW_KINDS = [
  'source_bucket',
  'placement_ref',
  'origin_segment',
  'unregistered_link',
  'site_origin_unknown',
  'unattributed',
  'total',
] as const;
export const LinkRowKindSchema = z.enum(LINK_ROW_KINDS);
export type LinkRowKind = z.infer<typeof LinkRowKindSchema>;

export const LinkRowStatusSchema = z.enum(['active', 'retired', 'computed']);
export type LinkRowStatus = z.infer<typeof LinkRowStatusSchema>;

/** Carry-only and unclicked rows are `none`, so they never flip an edge placement to `mixed` (§3.4). */
export function clickOriginModeOf(edgeClicks: number, originArrivals: number): ClickOriginMode {
  if (edgeClicks > 0 && originArrivals > 0) return 'mixed';
  if (edgeClicks > 0) return 'edge';
  return originArrivals > 0 ? 'origin' : 'none';
}

export const LinkRowSchema = z
  .strictObject({
    row_kind: LinkRowKindSchema,
    id: UuidSchema.nullable(),
    parent_id: UuidSchema.nullable(),
    label: z.string().min(1),
    channel_group: z.string().nullable(),
    ref_code: Ref7Schema.nullable(),
    published_form: PublishedFormSchema.nullable(),
    is_nurture: z.boolean(),
    status: LinkRowStatusSchema,
    // Kept apart everywhere: the two origins are never summed.
    edge_clicks: CountSchema,
    origin_arrivals: CountSchema,
    click_origin_mode: ClickOriginModeSchema,
    carry_hits: CountSchema,
    shared_touches: CountSchema,
    started_conversions: CountSchema.nullable(),
    first_touch_conversions: CountSchema.nullable(),
    last_touch_conversions: CountSchema.nullable(),
    cost_status: CostStatusSchema,
    cash_cents: CentsSchema.nullable(),
    loaded_cents: CentsSchema.nullable(),
    partial_cost: z.boolean(),
    actual_partial: z.boolean(),
    provenance: ProvenanceListSchema,
  })
  .superRefine((row, ctx) => {
    const reject = (field: string, message: string) => ctx.addIssue({ code: 'custom', message, path: [field] });

    const uncosted = row.cost_status === 'uncosted';
    if (uncosted !== (row.cash_cents === null)) reject('cash_cents', 'cents_must_be_null_exactly_when_uncosted');
    if (uncosted !== (row.loaded_cents === null)) reject('loaded_cents', 'cents_must_be_null_exactly_when_uncosted');
    if (row.click_origin_mode !== clickOriginModeOf(row.edge_clicks, row.origin_arrivals)) {
      reject('click_origin_mode', 'click_origin_mode_disagrees_with_counts');
    }

    const isEntity = row.row_kind === 'source_bucket' || row.row_kind === 'placement_ref';
    if (isEntity !== (row.id !== null)) reject('id', 'id_belongs_to_buckets_and_placements_only');
    if (isEntity === (row.status === 'computed')) reject('status', 'computed_status_belongs_to_computed_rows_only');
    if (!isEntity && row.ref_code !== null) reject('ref_code', 'computed_rows_are_not_linkable');
    if (!isEntity && row.published_form !== null) reject('published_form', 'computed_rows_are_not_linkable');
    if (row.row_kind === 'placement_ref' && row.ref_code === null) reject('ref_code', 'placement_requires_ref_code');
  });
export type LinkRow = z.infer<typeof LinkRowSchema>;

export const LinksTableDtoSchema = z.strictObject({
  program_id: UuidSchema,
  generated_at: Iso8601Schema,
  timezone: IanaTimezoneSchema,
  currency: CurrencySchema,
  window_days: WindowDaysSchema,
  goal_stage_key: z.string().min(1).nullable(),
  goal_options: z.array(z.strictObject({ stage_key: z.string().min(1), label: z.string().min(1) })),
  /** Null until a first attribution run has committed; conversion columns are then null as well. */
  attribution_run_id: UuidSchema.nullable(),
  rows: z.array(LinkRowSchema),
});
export type LinksTableDto = z.infer<typeof LinksTableDtoSchema>;

export const FunnelStepSchema = z.strictObject({
  stage_key: z.string().min(1),
  label: z.string().min(1),
  position: z.int(),
  count: CountSchema.nullable(),
  /** Null when the previous step is missing or zero. */
  rate_from_previous: z.number().nonnegative().nullable(),
  provenance: ProvenanceListSchema,
});
export type FunnelStep = z.infer<typeof FunnelStepSchema>;

export const LinkVersionDtoSchema = z.strictObject({
  id: UuidSchema,
  version: z.int().positive(),
  destination_url: HttpsUrlSchema,
  effective_from: Iso8601Schema,
  effective_to: Iso8601Schema.nullable(),
});
export type LinkVersionDto = z.infer<typeof LinkVersionDtoSchema>;

export const LinkInspectorDtoSchema = z.strictObject({
  row: LinkRowSchema,
  destination_url: HttpsUrlSchema.nullable(),
  short_url: HttpsUrlSchema.nullable(),
  direct_url: HttpsUrlSchema.nullable(),
  angle_tag: z.string().nullable(),
  format_tag: z.string().nullable(),
  /** Entered by a person and always shown as unverified. */
  manual_note: z.string().nullable(),
  last_click_at: Iso8601Schema.nullable(),
  last_conversion_sync_at: Iso8601Schema.nullable(),
  funnel: z.array(FunnelStepSchema),
  cost: CostBreakdownSchema,
  link_versions: z.array(LinkVersionDtoSchema),
});
export type LinkInspectorDto = z.infer<typeof LinkInspectorDtoSchema>;

// --- Overview

export const AttributionSummaryRowSchema = z
  .strictObject({
    credit_kind: CreditKindSchema,
    source_bucket_id: UuidSchema.nullable(),
    label: z.string().min(1),
    first_touch_credit_micros: CountSchema.nullable(),
    last_touch_credit_micros: CountSchema.nullable(),
    mixed_integrity: z.boolean(),
    model_sensitive: z.boolean(),
    provenance: ProvenanceListSchema,
  })
  .refine((row) => (row.credit_kind === 'attributed') === (row.source_bucket_id !== null), {
    message: 'only_attributed_credit_has_a_source_bucket',
    path: ['source_bucket_id'],
  });
export type AttributionSummaryRow = z.infer<typeof AttributionSummaryRowSchema>;

export const OverviewDtoSchema = z.strictObject({
  program_id: UuidSchema,
  generated_at: Iso8601Schema,
  timezone: IanaTimezoneSchema,
  currency: CurrencySchema,
  window_days: WindowDaysSchema,
  goal_stage_key: z.string().min(1).nullable(),
  headline: z.string().min(1),
  now: z
    .strictObject({
      edge_clicks: CountSchema,
      origin_arrivals: CountSchema,
      click_origin_mode: ClickOriginModeSchema,
      carry_hits: CountSchema,
      goal_conversions: CountSchema.nullable(),
      last_event_at: Iso8601Schema.nullable(),
      provenance: ProvenanceListSchema,
    })
    .refine((now) => now.click_origin_mode === clickOriginModeOf(now.edge_clicks, now.origin_arrivals), {
      message: 'click_origin_mode_disagrees_with_counts',
      path: ['click_origin_mode'],
    }),
  funnel: z.array(FunnelStepSchema),
  attribution: z.array(AttributionSummaryRowSchema),
  cost: CostBreakdownSchema,
  data_health: z.strictObject({
    reconciliation: OverviewReconciliationSchema,
    unknown_new_refs: CountSchema.nullable(),
    registry_snapshot_age_s: CountSchema.nullable(),
    /** Null when the worker has not reported yet; any other value than zero is an alert. */
    default_partition_rows: CountSchema.nullable(),
    platform_data_expires_at: Iso8601Schema.nullable(),
  }),
});
export type OverviewDto = z.infer<typeof OverviewDtoSchema>;

// --- Incomplete (§4.3)

/** Strict: subject, bucket, placement, campaign and utm filters are rejected as forbidden_filter. */
export const IncompleteRequestDtoSchema = z.strictObject({
  stage_key: z.string().min(1).optional(),
  min_idle_hours: CountSchema.optional(),
  cursor: z.string().min(1).optional(),
  limit: z.int().min(1).max(INCOMPLETE_LIMIT_MAX).default(INCOMPLETE_LIMIT_DEFAULT),
});
export type IncompleteRequestDto = z.infer<typeof IncompleteRequestDtoSchema>;

const incompletePersonShape = {
  email: z.email(),
  first_name: z.string().optional(),
  stage_key: z.string().min(1),
  completed_section_keys: z.array(z.string().min(1)),
  total_sections: CountSchema,
  furthest_section_label: z.string(),
  last_active_at_hour: Iso8601UtcHourSchema,
  idle_hours: CountSchema,
};

export const IncompleteOriginItemSchema = z.strictObject({
  identity_namespace: IdentityNamespaceSchema,
  external_subject_id: ExternalSubjectIdSchema,
  ...incompletePersonShape,
});
export type IncompleteOriginItem = z.infer<typeof IncompleteOriginItemSchema>;

/** Origin to server only. Joined in request-scoped memory and never persisted, cached, logged or forwarded. */
export const IncompleteResponseDtoSchema = z.strictObject({
  items: z.array(IncompleteOriginItemSchema).max(INCOMPLETE_LIMIT_MAX),
  next_cursor: z.string().min(1).nullable(),
  snapshot_at: Iso8601Schema,
  total_incomplete_estimate: CountSchema.optional(),
});
export type IncompleteResponseDto = z.infer<typeof IncompleteResponseDtoSchema>;

/** Folds case and dashes like the CHECK constraints on source_bucket.key, so no spelling slips through. */
function isComputedRowKey(key: string): boolean {
  const normalized = key.trim().toLowerCase().replace(/-/g, '_');
  return BANNED_SOURCE_BUCKET_KEYS.some((banned) => banned === normalized);
}

export const IncompleteBrowserItemSchema = z.strictObject({
  ...incompletePersonShape,
  /** Null for the Unattributed residual, which is not a bucket. */
  source_bucket_key: z
    .string()
    .min(1)
    .refine((key) => !isComputedRowKey(key), { message: 'computed_row_key' })
    .nullable(),
  source_bucket_label: z.string().min(1).nullable(),
  placement_ref_code: Ref7Schema.optional(),
  attribution_label: z.string().min(1),
  warmth_tier: SubjectWarmthTierSchema.nullable(),
});
export type IncompleteBrowserItem = z.infer<typeof IncompleteBrowserItemSchema>;

/** Strict, so a page that still carries identity_namespace or external_subject_id fails to serialize. */
export const IncompleteBrowserPageDtoSchema = z.strictObject({
  items: z.array(IncompleteBrowserItemSchema).max(INCOMPLETE_PAGE_MAX),
  next_cursor: z.string().min(1).nullable(),
  snapshot_at: Iso8601Schema,
  loaded_count: CountSchema.max(INCOMPLETE_SCAN_MAX),
  total_incomplete_estimate: CountSchema.nullable(),
  /** True when the page covers only part of the origin's records and must say so. */
  is_partial_scan: z.boolean(),
});
export type IncompleteBrowserPageDto = z.infer<typeof IncompleteBrowserPageDtoSchema>;

export const ReminderRequestDtoSchema = z
  .strictObject({
    idempotency_key: UuidSchema,
    dry_run: z.boolean(),
    template_key: z.string().min(1),
    stage_key: z.string().min(1).optional(),
    min_idle_hours: CountSchema.optional(),
    holdout_percent: z.int().min(0).max(REMINDER_HOLDOUT_MAX_PCT),
    is_final_deadline: z.boolean(),
    campaign_key: z.string().min(1),
    max_recipients: z.int().min(1).max(REMINDER_MAX_RECIPIENTS),
  })
  .refine((request) => !request.is_final_deadline || request.holdout_percent === 0, {
    message: 'final_deadline_forbids_holdout',
    path: ['holdout_percent'],
  });
export type ReminderRequestDto = z.infer<typeof ReminderRequestDtoSchema>;

export const ReminderResponseDtoSchema = z.strictObject({
  run_id: UuidSchema,
  idempotency_key: UuidSchema,
  dry_run: z.boolean(),
  status: ReminderStatusSchema,
  counts: z.strictObject({
    eligible: CountSchema,
    skipped_cooldown: CountSchema,
    skipped_cap: CountSchema,
    skipped_opted_out: CountSchema,
    skipped_terminal: CountSchema,
    holdout_assigned: CountSchema,
    queued_for_send: CountSchema,
  }),
  reason_code: z.string().min(1).nullable(),
});
export type ReminderResponseDto = z.infer<typeof ReminderResponseDtoSchema>;

// --- Audit

export const AuditEntrySchema = z.strictObject({
  id: UuidSchema,
  actor_type: ActorTypeSchema,
  actor_user_id: UuidSchema.nullable(),
  actor_api_key_id: UuidSchema.nullable(),
  action: AuditActionSchema,
  target_type: z.string().min(1),
  target_id: z.string().min(1),
  row_count: CountSchema.nullable(),
  reason: z.string().nullable(),
  metadata: z.record(z.string(), z.json()),
  created_at: Iso8601Schema,
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

export const AuditListDtoSchema = z.strictObject({
  items: z.array(AuditEntrySchema),
  next_cursor: z.string().min(1).nullable(),
});
export type AuditListDto = z.infer<typeof AuditListDtoSchema>;

// --- Settings. Secrets are represented by last_four only; strict objects reject everything else.

const LastFourSchema = z.string().min(1).max(4);

export const ProgramSettingsSchema = z
  .strictObject({
    id: UuidSchema,
    slug: z.string().min(1),
    name: z.string().min(1),
    series_key: z.string().nullable(),
    timezone: IanaTimezoneSchema,
    currency: CurrencySchema,
    default_labor_rate_cents: CentsSchema.nullable(),
    privacy_mode: PrivacyModeSchema,
    cookie_mode: CookieModeSchema,
    allow_bare_fallback: z.boolean(),
    current_state: ProgramStateSchema,
    review_window_active: z.boolean(),
    decision_blindness_enabled: z.boolean(),
    audience_age_policy: AudienceAgePolicySchema,
    privacy_policy_approved_at: Iso8601Schema.nullable(),
    privacy_policy_version: z.string().nullable(),
    program_end_at: Iso8601Schema.nullable(),
  })
  // The same rules as the CHECK constraints on `program` (§5.3).
  .refine((program) => (program.privacy_mode === 'M2') === (program.cookie_mode !== 'off'), {
    message: 'cookie_mode_conflicts_with_privacy_mode',
    path: ['cookie_mode'],
  })
  .refine((program) => program.audience_age_policy !== 'under_18_forced_m0' || program.privacy_mode === 'M0', {
    message: 'under_18_requires_m0',
    path: ['privacy_mode'],
  });
export type ProgramSettings = z.infer<typeof ProgramSettingsSchema>;

export const ConnectionSettingsSchema = z.strictObject({
  id: UuidSchema,
  program_id: UuidSchema.nullable(),
  connector_type: z.string().min(1),
  display_name: z.string().min(1),
  status: ConnectionStatusSchema,
  capability_manifest: ConnectorCapabilityManifestSchema,
  last_sync_at: Iso8601Schema.nullable(),
  last_test_status: ConnectionTestStatusSchema.nullable(),
  last_test_at: Iso8601Schema.nullable(),
  last_error_class: z.string().nullable(),
  secrets: z.array(
    z.strictObject({
      secret_name: z.string().min(1),
      provider: z.string().min(1),
      key_version: z.int().positive(),
      last_four: LastFourSchema,
      updated_at: Iso8601Schema,
    }),
  ),
});
export type ConnectionSettings = z.infer<typeof ConnectionSettingsSchema>;

export const ApiKeySettingsSchema = z.strictObject({
  id: UuidSchema,
  program_id: UuidSchema.nullable(),
  connector_id: UuidSchema.nullable(),
  key_prefix: z.string().regex(/^[0-9a-z]{8}$/),
  scope: ApiKeyScopeSchema,
  last_four: LastFourSchema,
  expires_at: Iso8601Schema.nullable(),
  revoked_at: Iso8601Schema.nullable(),
  created_at: Iso8601Schema,
});
export type ApiKeySettings = z.infer<typeof ApiKeySettingsSchema>;

export const RoleAssignmentSchema = z
  .strictObject({
    user_id: UuidSchema,
    /** Null for an org-wide membership, set for a program_role_grant. */
    program_id: UuidSchema.nullable(),
    role: RoleSchema,
    can_export_contacts: z.boolean(),
  })
  .refine((assignment) => assignment.role !== 'reviewer' || !assignment.can_export_contacts, {
    message: 'reviewer_cannot_export_contacts',
    path: ['can_export_contacts'],
  });
export type RoleAssignment = z.infer<typeof RoleAssignmentSchema>;

export const SettingsDtoSchema = z.strictObject({
  organization: z.strictObject({
    id: UuidSchema,
    slug: z.string().min(1),
    name: z.string().min(1),
    status: OrganizationStatusSchema,
  }),
  programs: z.array(ProgramSettingsSchema),
  connections: z.array(ConnectionSettingsSchema),
  api_keys: z.array(ApiKeySettingsSchema),
  role_assignments: z.array(RoleAssignmentSchema),
});
export type SettingsDto = z.infer<typeof SettingsDtoSchema>;

// --- Errors

/** `message` is static copy for people. Never put input, identifiers or driver errors in it. */
export const ApiErrorDtoSchema = z.strictObject({
  error: z.strictObject({
    code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    message: z.string().min(1),
    request_id: z.string().min(1).nullable(),
  }),
});
export type ApiErrorDto = z.infer<typeof ApiErrorDtoSchema>;
