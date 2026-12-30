import { z } from 'zod';

// Closed vocabularies of V3 §2-§5. Each one exports its values, a Zod enum and the inferred type.

// --- Tenancy and access (§5.1-§5.3)

export const ROLES = ['owner', 'admin', 'marketer', 'outreach', 'reviewer', 'analyst', 'volunteer', 'partner'] as const;
export const RoleSchema = z.enum(ROLES);
export type Role = z.infer<typeof RoleSchema>;

export const ORGANIZATION_STATUSES = ['active', 'suspended'] as const;
export const OrganizationStatusSchema = z.enum(ORGANIZATION_STATUSES);
export type OrganizationStatus = z.infer<typeof OrganizationStatusSchema>;

export const API_KEY_SCOPES = ['ingest', 'query', 'mcp', 'registry'] as const;
export const ApiKeyScopeSchema = z.enum(API_KEY_SCOPES);
export type ApiKeyScope = z.infer<typeof ApiKeyScopeSchema>;

export const API_KEY_SCOPE_CODES = ['in', 'qy', 'mc', 'rg'] as const;
export const ApiKeyScopeCodeSchema = z.enum(API_KEY_SCOPE_CODES);
export type ApiKeyScopeCode = z.infer<typeof ApiKeyScopeCodeSchema>;

export const ACTOR_TYPES = ['user', 'api_key', 'system'] as const;
export const ActorTypeSchema = z.enum(ACTOR_TYPES);
export type ActorType = z.infer<typeof ActorTypeSchema>;

export const AUDIT_ACTIONS = [
  'incomplete.export',
  'incomplete.reminder',
  'incomplete.access_denied',
  'secret.rotated',
  'privacy_mode.changed',
  'review_window.changed',
  'role.changed',
  'role.denied',
  'erasure.requested',
  'link.retired',
  'program.state_changed',
  'cost.superseded',
  'cycle.sealed',
  'connection.changed',
  'connection.deleted',
  'api_key.created',
  'api_key.revoked',
] as const;
export const AuditActionSchema = z.enum(AUDIT_ACTIONS);
export type AuditAction = z.infer<typeof AuditActionSchema>;

// --- Program configuration (§3.3, §5.3)

export const PRIVACY_MODES = ['M0', 'M1', 'M2'] as const;
export const PrivacyModeSchema = z.enum(PRIVACY_MODES);
export type PrivacyMode = z.infer<typeof PrivacyModeSchema>;

export const COOKIE_MODES = ['off', 'consent_gated', 'on'] as const;
export const CookieModeSchema = z.enum(COOKIE_MODES);
export type CookieMode = z.infer<typeof CookieModeSchema>;

export const PROGRAM_STATES = ['pre_open', 'open', 'closed', 'event_live', 'post_event'] as const;
export const ProgramStateSchema = z.enum(PROGRAM_STATES);
export type ProgramState = z.infer<typeof ProgramStateSchema>;

export const AUDIENCE_AGE_POLICIES = ['adult_18_plus', 'mixed_or_unknown', 'under_18_forced_m0'] as const;
export const AudienceAgePolicySchema = z.enum(AUDIENCE_AGE_POLICIES);
export type AudienceAgePolicy = z.infer<typeof AudienceAgePolicySchema>;

export const STAGE_KINDS = ['subject_conversion', 'attendance', 'custom'] as const;
export const StageKindSchema = z.enum(STAGE_KINDS);
export type StageKind = z.infer<typeof StageKindSchema>;

export const ENTRY_SEMANTICS = ['first_entry_only', 'repeatable'] as const;
export const EntrySemanticsSchema = z.enum(ENTRY_SEMANTICS);
export type EntrySemantics = z.infer<typeof EntrySemanticsSchema>;

export const TAG_DIMENSIONS = ['angle', 'format'] as const;
export const TagDimensionSchema = z.enum(TAG_DIMENSIONS);
export type TagDimension = z.infer<typeof TagDimensionSchema>;

export const TAG_STATUSES = ['active', 'deprecated'] as const;
export const TagStatusSchema = z.enum(TAG_STATUSES);
export type TagStatus = z.infer<typeof TagStatusSchema>;

// --- Provenance (§4.1, §5)

export const PROVENANCES = [
  'first_party',
  'edge_measured',
  'origin_measured',
  'platform_reported',
  'client_supplied',
  'linkedin_api',
  'estimated',
] as const;
export const ProvenanceSchema = z.enum(PROVENANCES);
export type Provenance = z.infer<typeof ProvenanceSchema>;

export const INGEST_PROVENANCES = ['first_party', 'edge_measured', 'origin_measured', 'client_supplied'] as const;
export const IngestProvenanceSchema = z.enum(INGEST_PROVENANCES);
export type IngestProvenance = z.infer<typeof IngestProvenanceSchema>;

export const DATA_PROVENANCE_CLASSES = [
  'first_party',
  'origin_measured',
  'client_supplied',
  'linkedin_api',
  'platform_reported',
] as const;
export const DataProvenanceClassSchema = z.enum(DATA_PROVENANCE_CLASSES);
export type DataProvenanceClass = z.infer<typeof DataProvenanceClassSchema>;

// --- Clicks, refs and touches (§3)

export const CLICK_ORIGINS = ['edge_redirect', 'origin_arrival', 'none'] as const;
export const ClickOriginSchema = z.enum(CLICK_ORIGINS);
export type ClickOrigin = z.infer<typeof ClickOriginSchema>;

export const CLICK_ORIGIN_MODES = ['edge', 'origin', 'none', 'mixed'] as const;
export const ClickOriginModeSchema = z.enum(CLICK_ORIGIN_MODES);
export type ClickOriginMode = z.infer<typeof ClickOriginModeSchema>;

export const TRAFFIC_CLASSES = ['human', 'bot', 'preview', 'prefetch', 'unknown'] as const;
export const TrafficClassSchema = z.enum(TRAFFIC_CLASSES);
export type TrafficClass = z.infer<typeof TrafficClassSchema>;

export const DEVICE_CLASSES = ['mobile', 'tablet', 'desktop', 'webview', 'unknown'] as const;
export const DeviceClassSchema = z.enum(DEVICE_CLASSES);
export type DeviceClass = z.infer<typeof DeviceClassSchema>;

export const MINT_SOURCES = ['edge', 'origin'] as const;
export const MintSourceSchema = z.enum(MINT_SOURCES);
export type MintSource = z.infer<typeof MintSourceSchema>;

export const REF_INTEGRITIES = ['signed_click', 'origin_signed', 'registry_bare', 'utm_only'] as const;
export const RefIntegritySchema = z.enum(REF_INTEGRITIES);
export type RefIntegrity = z.infer<typeof RefIntegritySchema>;

export const REGISTRY_STATUSES = ['verified', 'unverified', 'retired', 'expired', 'invalid_sig'] as const;
export const RegistryStatusSchema = z.enum(REGISTRY_STATUSES);
export type RegistryStatus = z.infer<typeof RegistryStatusSchema>;

export const TOUCH_TYPES = ['click', 'relay', 'referral', 'utm_only'] as const;
export const TouchTypeSchema = z.enum(TOUCH_TYPES);
export type TouchType = z.infer<typeof TouchTypeSchema>;

export const TOUCH_CLASSES = ['click', 'shared'] as const;
export const TouchClassSchema = z.enum(TOUCH_CLASSES);
export type TouchClass = z.infer<typeof TouchClassSchema>;

export const CARRIED_BY_VALUES = ['url', 'login_state', 'cookie', 'inline_conversion'] as const;
export const CarriedBySchema = z.enum(CARRIED_BY_VALUES);
export type CarriedBy = z.infer<typeof CarriedBySchema>;

export const REF_PARSE_CODES = [
  'ok',
  'malformed',
  'bad_checksum',
  'unsupported_ref_version',
  'invalid_mint_source',
  'non_zero_pad_bits',
  'unknown_kid',
  'bad_mac',
  'future_timestamp',
  'expired',
  'bare_ref_disabled',
  'source_mismatch',
] as const;
export const RefParseCodeSchema = z.enum(REF_PARSE_CODES);
export type RefParseCode = z.infer<typeof RefParseCodeSchema>;

// --- Links and hosts (§2.1, §5.3)

export const PUBLISHED_FORMS = ['wrapped', 'direct', 'both'] as const;
export const PublishedFormSchema = z.enum(PUBLISHED_FORMS);
export type PublishedForm = z.infer<typeof PublishedFormSchema>;

export const LINK_STATUSES = ['active', 'retired'] as const;
export const LinkStatusSchema = z.enum(LINK_STATUSES);
export type LinkStatus = z.infer<typeof LinkStatusSchema>;

export const BINDING_CODE_KINDS = ['canonical', 'alias'] as const;
export const BindingCodeKindSchema = z.enum(BINDING_CODE_KINDS);
export type BindingCodeKind = z.infer<typeof BindingCodeKindSchema>;

export const HOST_STATUSES = ['pending', 'active', 'retired'] as const;
export const HostStatusSchema = z.enum(HOST_STATUSES);
export type HostStatus = z.infer<typeof HostStatusSchema>;

// --- Ingest wire protocol (§4.1, §4.3)

export const EVENT_TYPES = [
  'arrival',
  'touch.bound',
  'stage.entered',
  'stage.progress',
  'daily_totals',
  'reminder.assigned',
  'subject.deleted',
] as const;
export const EventTypeSchema = z.enum(EVENT_TYPES);
export type EventType = z.infer<typeof EventTypeSchema>;

export const STATE_ACTIONS = ['entered', 'withdrawn', 'resubmitted', 'declined', 'deferred', 'reversed'] as const;
export const StateActionSchema = z.enum(STATE_ACTIONS);
export type StateAction = z.infer<typeof StateActionSchema>;

export const SUBJECT_DELETED_REASONS = ['erased', 'opt_out'] as const;
export const SubjectDeletedReasonSchema = z.enum(SUBJECT_DELETED_REASONS);
export type SubjectDeletedReason = z.infer<typeof SubjectDeletedReasonSchema>;

export const REMINDER_ARMS = ['sent', 'holdout'] as const;
export const ReminderArmSchema = z.enum(REMINDER_ARMS);
export type ReminderArm = z.infer<typeof ReminderArmSchema>;

export const REMINDER_STATUSES = ['preview', 'queued', 'completed', 'rejected'] as const;
export const ReminderStatusSchema = z.enum(REMINDER_STATUSES);
export type ReminderStatus = z.infer<typeof ReminderStatusSchema>;

export const ORIGIN_ERROR_KEYS = ['invalid_ref', 'expired_ref', 'retired_ref', 'outbox_error', 'rate_limited'] as const;
export const OriginErrorKeySchema = z.enum(ORIGIN_ERROR_KEYS);
export type OriginErrorKey = z.infer<typeof OriginErrorKeySchema>;

export const INGEST_RESULT_STATUSES = ['accepted', 'duplicate', 'rejected'] as const;
export const IngestResultStatusSchema = z.enum(INGEST_RESULT_STATUSES);
export type IngestResultStatus = z.infer<typeof IngestResultStatusSchema>;

export const REASON_CODES = [
  'ok',
  'duplicate_event',
  'invalid_schema',
  'unknown_event_type',
  'unknown_stage_key',
  'unknown_program_key',
  'invalid_state_action',
  'invalid_timestamp',
  'future_timestamp',
  'missing_identity_namespace',
  'missing_external_subject_id',
  'missing_instance_key',
  'invalid_ref_format',
  'invalid_ref_sig',
  'expired_ref',
  'retired_ref',
  'bare_ref_disabled',
  'unsupported_ref_version',
  'invalid_utm',
  'invalid_click_origin',
  'erased_subject_tombstoned',
  'opted_out_subject',
  'capability_disabled',
  'unknown_new_rate_limited',
  'payload_too_large',
  'batch_too_large',
  'unauthorized',
  'forbidden_scope',
  'review_window_active',
  'rate_limited',
  'internal_error',
] as const;
export const ReasonCodeSchema = z.enum(REASON_CODES);
export type ReasonCode = z.infer<typeof ReasonCodeSchema>;

// --- Conversions, attribution and cost (§5.3, §5.4)

export const CONVERSION_STATES = ['active', 'withdrawn', 'declined', 'deferred', 'reversed'] as const;
export const ConversionStateSchema = z.enum(CONVERSION_STATES);
export type ConversionState = z.infer<typeof ConversionStateSchema>;

export const ATTRIBUTION_VIEWS = ['first_touch', 'last_touch', 'linear', 'position_40_20_40', 'time_decay_7d'] as const;
export const AttributionViewSchema = z.enum(ATTRIBUTION_VIEWS);
export type AttributionView = z.infer<typeof AttributionViewSchema>;

export const ATTRIBUTION_RUN_STATUSES = ['running', 'committed', 'failed', 'superseded'] as const;
export const AttributionRunStatusSchema = z.enum(ATTRIBUTION_RUN_STATUSES);
export type AttributionRunStatus = z.infer<typeof AttributionRunStatusSchema>;

export const CREDIT_KINDS = ['attributed', 'unattributed', 'unregistered_utm', 'relay_origin_unknown'] as const;
export const CreditKindSchema = z.enum(CREDIT_KINDS);
export type CreditKind = z.infer<typeof CreditKindSchema>;

export const COST_STATUSES = ['actual', 'preset', 'uncosted'] as const;
export const CostStatusSchema = z.enum(COST_STATUSES);
export type CostStatus = z.infer<typeof CostStatusSchema>;

export const COST_ENTRY_STATUSES = ['active', 'superseded'] as const;
export const CostEntryStatusSchema = z.enum(COST_ENTRY_STATUSES);
export type CostEntryStatus = z.infer<typeof CostEntryStatusSchema>;

export const SCOPE_KINDS = ['source_bucket', 'placement_ref', 'campaign', 'shared_overhead'] as const;
export const ScopeKindSchema = z.enum(SCOPE_KINDS);
export type ScopeKind = z.infer<typeof ScopeKindSchema>;

export const ENTRY_KINDS = ['preset', 'actual'] as const;
export const EntryKindSchema = z.enum(ENTRY_KINDS);
export type EntryKind = z.infer<typeof EntryKindSchema>;

export const ALLOCATION_MODES = ['additive', 'carve_out'] as const;
export const AllocationModeSchema = z.enum(ALLOCATION_MODES);
export type AllocationMode = z.infer<typeof AllocationModeSchema>;

// --- Warmth (§7.3). Two ladders for two populations; a tier of one is never valid for the other.

export const SUBJECT_WARMTH_TIERS = [
  'terminal',
  'stalled_deep',
  'stalled_early',
  'active_deep',
  'active_early',
  'account_only',
] as const;
export const SubjectWarmthTierSchema = z.enum(SUBJECT_WARMTH_TIERS);
export type SubjectWarmthTier = z.infer<typeof SubjectWarmthTierSchema>;

export const CONTACT_LEAD_WARMTH_TIERS = [
  'unsubscribed_suppressed',
  'warm',
  'cool_dormant',
  'cold',
  'unobservable',
] as const;
export const ContactLeadWarmthTierSchema = z.enum(CONTACT_LEAD_WARMTH_TIERS);
export type ContactLeadWarmthTier = z.infer<typeof ContactLeadWarmthTierSchema>;

// --- Connections, sync and worker (§5.3, §9.4, §9.5)

export const CONNECTION_STATUSES = ['pending', 'active', 'error', 'disabled'] as const;
export const ConnectionStatusSchema = z.enum(CONNECTION_STATUSES);
export type ConnectionStatus = z.infer<typeof ConnectionStatusSchema>;

export const CONNECTION_TEST_STATUSES = ['pending', 'ok', 'failed'] as const;
export const ConnectionTestStatusSchema = z.enum(CONNECTION_TEST_STATUSES);
export type ConnectionTestStatus = z.infer<typeof ConnectionTestStatusSchema>;

export const SYNC_STREAM_STATUSES = ['idle', 'running', 'error'] as const;
export const SyncStreamStatusSchema = z.enum(SYNC_STREAM_STATUSES);
export type SyncStreamStatus = z.infer<typeof SyncStreamStatusSchema>;

export const R2_REPLAY_STATUSES = ['processing', 'completed', 'failed'] as const;
export const R2ReplayStatusSchema = z.enum(R2_REPLAY_STATUSES);
export type R2ReplayStatus = z.infer<typeof R2ReplayStatusSchema>;

export const ERASURE_LEDGER_BACKENDS = ['azure_blob', 'r2_s3'] as const;
export const ErasureLedgerBackendSchema = z.enum(ERASURE_LEDGER_BACKENDS);
export type ErasureLedgerBackend = z.infer<typeof ErasureLedgerBackendSchema>;

export const ERASURE_LEDGER_AUTH_MODES = ['managed_identity', 's3_keys'] as const;
export const ErasureLedgerAuthModeSchema = z.enum(ERASURE_LEDGER_AUTH_MODES);
export type ErasureLedgerAuthMode = z.infer<typeof ErasureLedgerAuthModeSchema>;

export const CORE_TASK_NAMES = [
  'erasure.process',
  'erasure.replay',
  'edge.r2_replay',
  'attribution.rerun',
  'retention.purge',
  'connector.test_connection',
  'connector.sync',
  'vault.rewrap',
  'cycle.seal',
] as const;
export const CoreTaskNameSchema = z.enum(CORE_TASK_NAMES);
export type CoreTaskName = z.infer<typeof CoreTaskNameSchema>;
