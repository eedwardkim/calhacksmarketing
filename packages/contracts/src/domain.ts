import { z } from 'zod';
import type { ATTRIBUTION_WINDOW_DAYS_ALLOWED } from './constants';
import type {
  AllocationMode,
  AttributionView,
  ContactLeadWarmthTier,
  ConversionState,
  CostEntryStatus,
  EntryKind,
  IngestProvenance,
  Provenance,
  RefIntegrity,
  RegistryStatus,
  SubjectWarmthTier,
  TouchClass,
  TouchType,
} from './enums';
import { CentsSchema, CountSchema, CurrencySchema } from './primitives';

// Types behind the §9.3 ports. Database rows and wire objects use snake_case like their columns;
// call contexts use camelCase like the port parameters.

export type { EdgeBindingKvValue, EdgeHostKvValue, ProgramStateKvValue } from './kv';
export type { SignedRegistrySnapshot } from './registry';
export type { ErasureLedgerEntry } from './ledger';
export type { EdgeBatchRequest, IngestBatchRequest, IngestBatchResponse } from './ingest';

// --- Vault (§8.1)

export interface VaultAad {
  orgId: string;
  connectionId: string;
  /** Must not contain "|", the separator of the canonical AAD. */
  secretName: string;
  /** Must not contain "|", the separator of the canonical AAD. */
  provider: string;
  keyVersion: number;
  wrapKeyVersion: number;
}

export interface WrappedSecretEnvelope {
  key_version: number;
  wrap_key_version: number;
  /** 32 bytes, raw X25519. */
  ephemeral_pub_key: Uint8Array;
  /** 12 bytes. */
  wrap_nonce: Uint8Array;
  /** 48 bytes: 32-byte DEK plus the GCM tag. */
  wrapped_dek: Uint8Array;
  /** 12 bytes. */
  ciphertext_nonce: Uint8Array;
  ciphertext: Uint8Array;
  aad_canonical: string;
}

// --- Dead-letter replay (§5.3 r2_replay_object, §10)

export interface R2ShardRef {
  bucketPrefix: string;
  objectKey: string;
  etag: string;
  sizeBytes: number;
  lastModified: string;
}

export interface ShardResult {
  processed: number;
  duplicates: number;
  quarantined: number;
}

export interface ScrubbedQuarantineRecord {
  batch_id: string;
  line: number;
  error_class: string;
  quarantined_at: string;
  /** Raw subject identifiers are removed before a record reaches this type (§10). */
  record: Record<string, unknown> & { external_subject_id?: never; referrer_subject_id?: never };
}

// --- Attribution (§3.4, §5.3)

export type AttributionWindowDays = (typeof ATTRIBUTION_WINDOW_DAYS_ALLOWED)[number];

export interface AttributionConversion {
  id: string;
  subject_id: string;
  stage_id: string;
  entered_at: string;
  current_state: ConversionState;
  is_funnel_eligible: boolean;
}

export interface AttributionCreditTarget {
  placement_ref_id: string;
  source_bucket_id: string;
  campaign_id: string | null;
}

export interface AttributionTouch {
  id: string;
  subject_id: string;
  touch_type: TouchType;
  touch_class: TouchClass;
  /** The clicked placement, used by the duplicate-hop window. */
  placement_ref_id: string | null;
  /**
   * The upstream parent for a valid relay, otherwise the clicked placement. Null for utm_only touches
   * and for relays whose parent did not validate.
   */
  credit_target: AttributionCreditTarget | null;
  ref_integrity: RefIntegrity;
  mixed_integrity: boolean;
  registry_status: RegistryStatus;
  is_nurture: boolean;
  arrived_at: string;
}

export interface AttributionInput {
  org_id: string;
  program_id: string;
  run_id: string;
  window_days: AttributionWindowDays;
  integrity_filter: 'all' | 'signed_only';
  views: readonly AttributionView[];
  conversions: readonly AttributionConversion[];
  touches: readonly AttributionTouch[];
}

interface AttributionCreditBase {
  org_id: string;
  run_id: string;
  program_id: string;
  conversion_id: string;
  view: AttributionView;
  ref_integrity: RefIntegrity | null;
  mixed_integrity: boolean;
  /** Integer in 0..1_000_000. */
  credit_micros: number;
}

interface NoCreditTarget {
  source_bucket_id: null;
  placement_ref_id: null;
  campaign_id: null;
}

/** The engine is pure, so the row id is assigned by whoever persists the row. */
export type AttributionCreditRow =
  | (AttributionCreditBase & AttributionCreditTarget & { credit_kind: 'attributed'; touch_id: string })
  | (AttributionCreditBase & NoCreditTarget & { credit_kind: 'unattributed'; touch_id: null; credit_micros: 1_000_000 })
  | (AttributionCreditBase & NoCreditTarget & { credit_kind: 'unregistered_utm'; touch_id: string })
  | (AttributionCreditBase & NoCreditTarget & { credit_kind: 'relay_origin_unknown'; touch_id: string });

// --- Cost (§5.3 cost_entry, §5.4). Integer cents; null means unavailable, never zero.

type CostEntryScope =
  | { scope_kind: 'source_bucket'; source_bucket_id: string; placement_ref_id: null; campaign_id: null; drop_key: string | null }
  | { scope_kind: 'placement_ref'; source_bucket_id: null; placement_ref_id: string; campaign_id: null; drop_key: string | null }
  | { scope_kind: 'campaign'; source_bucket_id: null; placement_ref_id: null; campaign_id: string; drop_key: string | null }
  | { scope_kind: 'shared_overhead'; source_bucket_id: null; placement_ref_id: null; campaign_id: null; drop_key: string };

export type CostEntry = CostEntryScope & {
  id: string;
  org_id: string;
  program_id: string;
  period_start: string;
  period_end: string;
  entry_kind: EntryKind;
  allocation_mode: AllocationMode;
  replaces_preset: boolean;
  cash_cents: number;
  labor_minutes: number;
  labor_rate_cents_snapshot: number | null;
  in_kind_cents: number;
  loaded_cents: number;
  currency: string;
  status: CostEntryStatus;
  superseded_by_id: string | null;
  provenance: Provenance;
};

export type CostScope = { program_id: string; period_start: string; period_end: string } & (
  | { scope_kind: 'program'; source_bucket_ids: readonly string[] }
  | { scope_kind: 'source_bucket'; source_bucket_id: string; child_placement_ref_ids: readonly string[] }
  | { scope_kind: 'placement_ref'; placement_ref_id: string }
  | { scope_kind: 'campaign'; campaign_id: string }
);

export const CostBreakdownSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('uncosted'),
    cash_cents: z.null(),
    labor_cents: z.null(),
    in_kind_cents: z.null(),
    loaded_cents: z.null(),
    currency: CurrencySchema.nullable(),
    partial_cost: z.boolean(),
    actual_partial: z.literal(false),
  }),
  z.strictObject({
    status: z.enum(['actual', 'preset']),
    cash_cents: CentsSchema,
    labor_cents: CentsSchema,
    in_kind_cents: CentsSchema,
    loaded_cents: CentsSchema,
    currency: CurrencySchema,
    partial_cost: z.boolean(),
    actual_partial: z.boolean(),
  }),
]);
export type CostBreakdown = z.infer<typeof CostBreakdownSchema>;

// --- Warmth (§7.3)

/** Fields that do not exist for the requested population are null. */
export interface WarmthInput {
  now: string;
  /**
   * True only when privacy_mode is M2 and cookie_mode is not off. Without it a contact lead is
   * `unobservable`, which must not be mistaken for `cold`. Ignored for subjects.
   */
  cookie_tracking_enabled: boolean;
  last_active_at: string | null;
  last_click_at: string | null;
  completed_section_count: number | null;
  total_sections: number | null;
  has_terminal_conversion: boolean;
  opted_out_at: string | null;
  unsubscribed_at: string | null;
}

export interface WarmthResult {
  tier: SubjectWarmthTier | ContactLeadWarmthTier;
  last_signal_at: string | null;
}

// --- Reconciliation and suppression

export const ReconciliationResultSchema = z.discriminatedUnion('status', [
  z.strictObject({
    // No origin baseline: there is no percentage to report.
    status: z.literal('unavailable'),
    origin_active: CountSchema.nullable(),
    core_active: CountSchema,
    delta_pct: z.null(),
  }),
  z.strictObject({
    status: z.enum(['ok', 'warn', 'hide']),
    origin_active: CountSchema,
    core_active: CountSchema,
    delta_pct: z.number().nonnegative(),
  }),
]);
export type ReconciliationResult = z.infer<typeof ReconciliationResultSchema>;

/**
 * The result as the Overview shows it (§6). For a small group only the status is left: any one of the
 * three numbers would give the others away.
 */
export const OverviewReconciliationSchema = z.union([
  z.strictObject({
    status: z.literal('unavailable'),
    suppressed: z.literal(false),
    origin_active: CountSchema.nullable(),
    core_active: CountSchema,
    delta_pct: z.null(),
  }),
  z.strictObject({
    status: z.enum(['ok', 'warn', 'hide']),
    suppressed: z.literal(false),
    origin_active: CountSchema,
    core_active: CountSchema,
    delta_pct: z.number().nonnegative(),
  }),
  z.strictObject({
    status: z.enum(['unavailable', 'ok', 'warn', 'hide']),
    suppressed: z.literal(true),
    reason: z.literal('small_sample'),
    origin_active: z.null(),
    core_active: z.null(),
    delta_pct: z.null(),
  }),
]);
export type OverviewReconciliation = z.infer<typeof OverviewReconciliationSchema>;

export interface CanonicalAggregateRow {
  row_key: string;
  label: string;
  /** Distinct subjects behind the row; compared against the suppression threshold. */
  sample_n: number;
  metrics: Record<string, number | null>;
  provenance: Provenance[];
}

export interface CanonicalAggregateTable {
  dimension: string;
  metric_keys: string[];
  rows: CanonicalAggregateRow[];
  total: CanonicalAggregateRow | null;
}

export type SuppressedRow =
  | (CanonicalAggregateRow & { suppressed: false })
  | {
      suppressed: true;
      /** `complementary` hides a second row so the first cannot be derived from the total. */
      reason: 'small_sample' | 'complementary';
      row_key: string;
      label: string;
      sample_n: null;
      metrics: Record<string, null>;
      provenance: Provenance[];
    };

export interface SuppressedTable {
  dimension: string;
  metric_keys: string[];
  min_n: number;
  rows: SuppressedRow[];
  total: SuppressedRow | null;
}

// --- Cycle seal (§5.3 rollup_sealed, §8.4)

export interface SealedInput {
  program_id: string;
  metric_key: string;
  dimensions: Record<string, string | null>;
  value: number | null;
  provenance: Provenance;
}

export interface SealedRollupPayload {
  program_id: string;
  /** Limited to the four classes that rollup_sealed accepts; provider-derived data cannot be sealed. */
  provenance: IngestProvenance;
  checksum_sha256: string;
  rows: (Omit<SealedInput, 'provenance'> & { provenance: IngestProvenance })[];
}

// --- Ingest contexts (§4.1, §4.2)

export interface IngestAuthContext {
  orgId: string;
  apiKeyId: string;
  /** Null when the key may write to every program of its org. */
  apiKeyProgramId: string | null;
  /** Authoritative for manifest checks, event connector_id and dedupe namespaces. */
  connectorId: string;
  receivedAt: string;
}

/** Edge batches span tenants, so this context deliberately has no org. */
export interface EdgeAuthContext {
  batchId: string;
  receivedAt: string;
}
