// V3 Appendix B, frozen. Change a value only by changing the specification first.

// Signed click refs (§3.1)
export const REF_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const REF_EPOCH_UNIX_S = 1_767_225_600; // 2026-01-01T00:00:00Z
export const REF_SIG_BYTES = 22;
export const REF_TOTAL_CHARS = 44; // 7 + 1 + 36
export const REF_CODE_MAX_RETRIES = 8;
export const REF_COLLISION_ALERT_PCT = 0.01;
export const SIGNED_CLICK_VER_HMAC = 0x1;
export const SIGNED_CLICK_VER_ED25519_RESERVED = 0x2; // rejected with unsupported_ref_version until Phase 5
export const SIGNED_CLICK_TTL_S = 5_184_000; // 60 days, inclusive
export const COOKIE_TTL_S = 5_184_000;
export const CLOCK_SKEW_MAX_S = 300;
export const INGEST_TIMESTAMP_SKEW_S = 300;
export const KEY_RETENTION_MIN_DAYS = 74;
export const KEY_RETENTION_DEFAULT_DAYS = 90;
export const LEDGER_KEY_RETENTION_MIN_DAYS = 65;
export const DUP_HOP_WINDOW_S = 5;
export const CARRY_DEDUPE_WINDOW_S = 3600; // one UTC hour, shared by both carry paths (§3.4)

// Cookies, next= and QR
export const NEXT_URL_MAX_LEN = 2048;
export const COOKIE_MAX_BYTES = 1024;
export const QR_MAX_HOST_LEN = 51;
export const QR_MAX_URL_LEN = 67;

// Edge and registry freshness
export const KILL_SWITCH_SLA_S = 60;
export const SNAPSHOT_WARN_STALE_S = 900;
export const BARE_CUTOFF_S = 3600;
export const SIGNED_CUTOFF_S = 86_400;
export const UNKNOWN_NEW_RATE_HOST_MIN = 60;
export const UNKNOWN_NEW_RATE_IP_MIN = 10;
export const UNKNOWN_NEW_DAILY_CAP = 1000;

// Ingest, queue and replay
export const INGEST_MAX_BODY_BYTES = 2_097_152;
export const INGEST_MAX_EVENTS = 500;
export const EDGE_INGEST_MAX_BODY_BYTES = 1_048_576;
export const QUEUE_BATCH_MAX = 100;
export const QUEUE_BATCH_TIMEOUT_S = 30;
export const QUEUE_CONCURRENCY_MAX = 2;
export const QUEUE_MAX_RETRIES = 5;
export const QUEUE_FETCH_TIMEOUT_S = 30;
export const QUEUE_RETRY_DELAYS_S = [30, 60, 180, 420, 900] as const;
export const R2_REPLAY_LOOKBACK_HOURS = 48;
export const R2_REPLAY_MAX_SHARDS_PER_RUN = 200;
export const R2_REPLAY_LEASE_EXPIRE_S = 900;
export const SENDGRID_MAX_BODY_BYTES = 1_048_576;
export const SENDGRID_REPLAY_S = 86_400;
export const MESSAGE_HASH_TTL_D = 30;
export const EVENT_RETENTION_MONTHS = 13;

// Attribution and statistics
export const CREDIT_TOTAL_MICROS = 1_000_000;
export const ATTRIBUTION_WINDOW_DAYS_DEFAULT = 30;
export const ATTRIBUTION_WINDOW_DAYS_ALLOWED = [7, 30, 60] as const;
export const SMALL_SAMPLE_SUPPRESS_N = 10;
export const SMALL_SAMPLE_CI_MIN_N = 30;
export const MODEL_SENSITIVE_REL_DELTA = 0.2;
export const MODEL_SENSITIVE_MIN_SUBJECTS = 15;
export const ML_ATTRIBUTION_MIN_OUTCOMES = 300;
export const ML_ATTRIBUTION_MIN_MULTI_TOUCH_PCT = 0.2;
export const RECON_WARN_PCT = 1.0;
export const RECON_HIDE_PCT = 5.0;

// Incomplete view, exports and reminders (§4.3)
export const STALL_THRESHOLD_DEFAULT_H = 48;
export const INCOMPLETE_LIMIT_DEFAULT = 50;
export const INCOMPLETE_LIMIT_MAX = 100;
export const INCOMPLETE_SCAN_MAX = 1000;
export const INCOMPLETE_PAGE_MAX = 50;
export const INCOMPLETE_EXPORT_MAX_ROWS = 500;
export const INCOMPLETE_EXPORT_USER_DAILY_MAX = 5;
export const INCOMPLETE_EXPORT_ORG_DAILY_MAX = 20;
export const COOLDOWN_MIN_H = 72;
export const REMINDER_MAX_PER_PROGRAM = 3;
export const REMINDER_HOLDOUT_MAX_PCT = 20;
export const REMINDER_MAX_RECIPIENTS = 2000;
export const REMINDER_IDEMPOTENCY_TTL_D = 30;
export const STEP_UP_MUTATION_MAX_AGE_S = 300;
export const EXPORT_STEP_UP_MAX_AGE_S = 900;

// Retention
export const ATTRIBUTION_RUN_PURGE_DAYS = 30; // superseded and failed runs only, never the active one (§5.4)
export const LINKEDIN_ORG_TTL_D = 56;
export const LINKEDIN_POST_TTL_D = 180;
export const LINKEDIN_PAGE_TTL_D = 365;
export const APPLICANT_LINKAGE_TTL_MONTHS = 24;

// Credentials and capacity
export const API_KEY_RAND_LEN = 32;
export const SIGNING_SECRET_ENC_BYTES = 62; // 1 + 1 + 12 + 32 + 16
export const POOL_WEB_MAX = 6;
export const POOL_WORKER_MAX = 4;
export const POOL_MIGRATOR_MAX = 1;
export const ACA_JOB_TIMEOUT_S = 240;
export const ACA_JOB_PARALLELISM = 1;
export const ACA_JOB_RETRY_LIMIT = 0;

/** Rejected as organization.slug and as the first segment of any short_binding (§2.1). */
export const RESERVED_SLUGS = [
  'admin',
  'api',
  'health',
  'privacy',
  'terms',
  '.well-known',
  'robots.txt',
  'favicon.ico',
  'bio',
  'v1',
  'static',
  'assets',
  '_next',
] as const;

/** Computed rows that can never be a source_bucket.key (§2.2). */
export const BANNED_SOURCE_BUCKET_KEYS = [
  'unattributed',
  'direct',
  'unregistered_link',
  'site_origin_unknown',
] as const;

/** The only tasks app_web may enqueue through public.enqueue_worker_job (§5.1). */
export const ENQUEUEABLE_TASKS = [
  'erasure.process',
  'connector.test_connection',
  'connector.sync',
  'attribution.rerun',
  'cycle.seal',
] as const;
