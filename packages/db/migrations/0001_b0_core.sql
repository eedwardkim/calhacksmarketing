-- 0001_b0_core.sql: Waggle core schema (docs/canonical-spec.md V3 §5).
--
-- Runs as `migrator`, in one transaction, right after the graphile-worker migrations.
-- Contains no credentials and creates no roles: infra/docker/pg-init/00-roles.sh does that.
--
-- Conventions
--   * Every column is NOT NULL unless V3 marks it NULL.
--   * Primary keys are application-generated UUIDv7 values; only auth.* ids are database-generated.
--   * Tenant foreign keys are composite. Where both rows carry program_id the key includes it, so a
--     row can never point at another program's bucket, campaign, stage or tag.

-- ---------------------------------------------------------------------------------------------
-- 1. Preconditions
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
  r record;
  n int := 0;
BEGIN
  IF current_setting('server_version_num')::int < 160000 THEN
    RAISE EXCEPTION 'PostgreSQL 16 or newer is required';
  END IF;
  IF current_user <> 'migrator' THEN
    RAISE EXCEPTION '0001_b0_core.sql must run as migrator, not %', current_user;
  END IF;

  FOR r IN
    SELECT rolname, rolcanlogin, rolsuper, rolbypassrls, rolinherit, rolcreatedb, rolcreaterole, rolreplication
    FROM pg_roles
    WHERE rolname IN ('migrator', 'app_web', 'app_worker', 'waggle_resolver')
  LOOP
    n := n + 1;
    IF r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication THEN
      RAISE EXCEPTION 'role % must be NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION', r.rolname;
    END IF;
    IF r.rolname = 'waggle_resolver' THEN
      IF r.rolcanlogin OR r.rolinherit OR NOT r.rolbypassrls THEN
        RAISE EXCEPTION 'role waggle_resolver must be NOLOGIN NOINHERIT BYPASSRLS';
      END IF;
    ELSIF r.rolbypassrls OR NOT r.rolcanlogin THEN
      RAISE EXCEPTION 'role % must be LOGIN NOBYPASSRLS', r.rolname;
    END IF;
  END LOOP;
  IF n <> 4 THEN
    RAISE EXCEPTION 'expected roles migrator, app_web, app_worker and waggle_resolver; found %', n;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_auth_members
    WHERE roleid = 'waggle_resolver'::regrole AND member = 'migrator'::regrole
      AND set_option AND NOT inherit_option
  ) THEN
    RAISE EXCEPTION 'waggle_resolver must be granted to migrator WITH INHERIT FALSE, SET TRUE';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members
    WHERE roleid IN ('waggle_resolver'::regrole, 'migrator'::regrole)
      AND member IN ('app_web'::regrole, 'app_worker'::regrole)
  ) THEN
    RAISE EXCEPTION 'app_web and app_worker must not be members of waggle_resolver or migrator';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'graphile_worker' AND p.proname = 'add_job'
  ) THEN
    RAISE EXCEPTION 'graphile_worker.add_job is missing; run graphile-worker migrations first';
  END IF;
END
$$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app_web, app_worker, waggle_resolver;

-- ---------------------------------------------------------------------------------------------
-- 2. Better Auth schema
--    Physical names are what better-auth@1.7.32 emits for schemaName 'auth' and generateId 'uuid'.
--    packages/db/src/auth-schema.db.test.ts fails if the installed version starts to disagree.
-- ---------------------------------------------------------------------------------------------
CREATE SCHEMA auth;

CREATE TABLE auth."user" (
  "id"            uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  "name"          text NOT NULL,
  "email"         text NOT NULL UNIQUE,
  "emailVerified" boolean NOT NULL,
  "image"         text,
  "createdAt"     timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"     timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at      timestamptz NULL  -- soft delete only; rows are never removed
);

CREATE TABLE auth.session (
  "id"        uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  "expiresAt" timestamptz NOT NULL,
  "token"     text NOT NULL UNIQUE,
  "createdAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamptz NOT NULL,
  "ipAddress" text,
  "userAgent" text,
  "userId"    uuid NOT NULL REFERENCES auth."user" ("id") ON DELETE CASCADE
);
CREATE INDEX "session_userId_idx" ON auth.session ("userId");

CREATE TABLE auth.account (
  "id"                    uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  "accountId"             text NOT NULL,
  "providerId"            text NOT NULL,
  "userId"                uuid NOT NULL REFERENCES auth."user" ("id") ON DELETE CASCADE,
  "accessToken"           text,
  "refreshToken"          text,
  "idToken"               text,
  "accessTokenExpiresAt"  timestamptz,
  "refreshTokenExpiresAt" timestamptz,
  "scope"                 text,
  "password"              text,
  "createdAt"             timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"             timestamptz NOT NULL
);
CREATE INDEX "account_userId_idx" ON auth.account ("userId");

CREATE TABLE auth.verification (
  "id"         uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  "identifier" text NOT NULL,
  "value"      text NOT NULL,
  "expiresAt"  timestamptz NOT NULL,
  "createdAt"  timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"  timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "verification_identifier_idx" ON auth.verification ("identifier");

REVOKE ALL ON SCHEMA auth FROM PUBLIC;
GRANT USAGE ON SCHEMA auth TO app_web;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth."user", auth.session, auth.account, auth.verification TO app_web;

-- ---------------------------------------------------------------------------------------------
-- 3. Organizations, hosts, membership
-- ---------------------------------------------------------------------------------------------
CREATE TABLE organization (
  id              uuid PRIMARY KEY,
  slug            text NOT NULL UNIQUE,
  name            text NOT NULL,
  default_host_id uuid NULL,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT organization_slug_format CHECK (slug ~ '^[a-z0-9-]+$'),
  CONSTRAINT organization_slug_reserved CHECK (slug NOT IN (
    'admin', 'api', 'health', 'privacy', 'terms', '.well-known', 'robots.txt', 'favicon.ico',
    'bio', 'v1', 'static', 'assets', '_next'))
);

CREATE TABLE host (
  id                 uuid PRIMARY KEY,
  org_id             uuid NULL REFERENCES organization (id),  -- NULL = shared platform host
  hostname           text NOT NULL UNIQUE,
  is_shared          boolean NOT NULL,
  cf_hostname_id     text NULL,
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'retired')),
  pending_expires_at timestamptz NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT host_hostname_normalized CHECK (
    hostname = lower(hostname) AND hostname ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' AND length(hostname) <= 253),
  CONSTRAINT host_shared_has_no_org CHECK (is_shared = (org_id IS NULL))
);
CREATE INDEX host_org_idx ON host (org_id) WHERE org_id IS NOT NULL;

ALTER TABLE organization
  ADD CONSTRAINT organization_default_host_fk FOREIGN KEY (default_host_id) REFERENCES host (id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE membership (
  org_id              uuid NOT NULL REFERENCES organization (id),
  user_id             uuid NOT NULL REFERENCES auth."user" ("id") ON DELETE RESTRICT,
  role                text NOT NULL CHECK (role IN (
                        'owner', 'admin', 'marketer', 'outreach', 'reviewer', 'analyst', 'volunteer', 'partner')),
  can_export_contacts boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id),
  CONSTRAINT membership_reviewer_no_export CHECK (role <> 'reviewer' OR NOT can_export_contacts)
);
CREATE INDEX membership_user_idx ON membership (user_id);

-- ---------------------------------------------------------------------------------------------
-- 4. Programs and stages
-- ---------------------------------------------------------------------------------------------
CREATE TABLE program (
  org_id                     uuid NOT NULL REFERENCES organization (id),
  id                         uuid NOT NULL,
  slug                       text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]*$'),
  name                       text NOT NULL,
  series_key                 text NULL,
  timezone                   text NOT NULL,
  currency                   char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  default_labor_rate_cents   int NULL CHECK (default_labor_rate_cents >= 0),
  goals_json                 jsonb NOT NULL DEFAULT '{}',
  privacy_mode               text NOT NULL DEFAULT 'M0' CHECK (privacy_mode IN ('M0', 'M1', 'M2')),
  cookie_mode                text NOT NULL DEFAULT 'off' CHECK (cookie_mode IN ('off', 'consent_gated', 'on')),
  allow_bare_fallback        boolean NOT NULL DEFAULT true,
  privacy_policy_approved_at timestamptz NULL,
  privacy_policy_version     text NULL,
  current_state              text NOT NULL DEFAULT 'pre_open'
                               CHECK (current_state IN ('pre_open', 'open', 'closed', 'event_live', 'post_event')),
  review_window_active       boolean NOT NULL DEFAULT false,
  decision_blindness_enabled boolean NOT NULL DEFAULT false,
  audience_age_policy        text NOT NULL
                               CHECK (audience_age_policy IN ('adult_18_plus', 'mixed_or_unknown', 'under_18_forced_m0')),
  program_end_at             timestamptz NULL,
  active_attribution_run_id  uuid NULL,
  sealed_at                  timestamptz NULL,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, slug),
  CONSTRAINT program_mode_matrix CHECK (
    (privacy_mode IN ('M0', 'M1') AND cookie_mode = 'off')
    OR (privacy_mode = 'M2' AND cookie_mode IN ('consent_gated', 'on'))),
  CONSTRAINT program_under_18_forced_m0 CHECK (
    audience_age_policy <> 'under_18_forced_m0' OR (privacy_mode = 'M0' AND cookie_mode = 'off'))
);

CREATE TABLE program_role_grant (
  org_id              uuid NOT NULL,
  program_id          uuid NOT NULL,
  user_id             uuid NOT NULL REFERENCES auth."user" ("id") ON DELETE RESTRICT,
  role                text NOT NULL CHECK (role IN (
                        'owner', 'admin', 'marketer', 'outreach', 'reviewer', 'analyst', 'volunteer', 'partner')),
  can_export_contacts boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, program_id, user_id),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id),
  CONSTRAINT program_role_grant_reviewer_no_export CHECK (role <> 'reviewer' OR NOT can_export_contacts)
);
CREATE INDEX program_role_grant_user_idx ON program_role_grant (org_id, user_id);

CREATE TABLE program_stage (
  org_id                    uuid NOT NULL,
  id                        uuid NOT NULL,
  program_id                uuid NOT NULL,
  key                       text NOT NULL,
  label                     text NOT NULL,
  position                  int NOT NULL,
  stage_kind                text NOT NULL CHECK (stage_kind IN ('subject_conversion', 'attendance', 'custom')),
  is_terminal               boolean NOT NULL,
  is_primary_goal           boolean NOT NULL DEFAULT false,
  is_reversible             boolean NOT NULL,
  is_funnel_eligible        boolean NOT NULL,
  is_repeatable             boolean NOT NULL,
  is_decision_blind         boolean NOT NULL,
  supports_section_progress boolean NOT NULL,
  entry_semantics           text NOT NULL CHECK (entry_semantics IN ('first_entry_only', 'repeatable')),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, program_id, id),
  UNIQUE (org_id, program_id, key),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id),
  CONSTRAINT program_stage_repeat_semantics CHECK (
    (is_repeatable AND entry_semantics = 'repeatable')
    OR (NOT is_repeatable AND entry_semantics = 'first_entry_only'))
);
CREATE UNIQUE INDEX uq_program_stage_primary_goal ON program_stage (org_id, program_id) WHERE is_primary_goal;

CREATE TABLE program_stage_section (
  org_id      uuid NOT NULL,
  id          uuid NOT NULL,
  program_id  uuid NOT NULL,
  stage_id    uuid NOT NULL,
  section_key text NOT NULL,
  label       text NOT NULL,
  position    int NOT NULL,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, stage_id, section_key),
  FOREIGN KEY (org_id, program_id, stage_id) REFERENCES program_stage (org_id, program_id, id)
);

CREATE TABLE program_tag (
  org_id     uuid NOT NULL,
  id         uuid NOT NULL,
  program_id uuid NOT NULL,
  dimension  text NOT NULL CHECK (dimension IN ('angle', 'format')),
  slug       text NOT NULL,
  label      text NOT NULL,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deprecated')),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, program_id, id),
  UNIQUE (org_id, program_id, dimension, slug),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id)
);

-- ---------------------------------------------------------------------------------------------
-- 5. Campaigns, buckets, placements, bindings
-- ---------------------------------------------------------------------------------------------
CREATE TABLE campaign (
  org_id     uuid NOT NULL,
  id         uuid NOT NULL,
  program_id uuid NOT NULL,
  key        text NOT NULL,
  name       text NOT NULL,
  starts_at  timestamptz NOT NULL,
  ends_at    timestamptz NOT NULL,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, program_id, id),
  UNIQUE (org_id, program_id, key),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id),
  CONSTRAINT campaign_period CHECK (starts_at <= ends_at)
);

CREATE TABLE source_bucket (
  org_id              uuid NOT NULL,
  id                  uuid NOT NULL,
  program_id          uuid NOT NULL,
  default_campaign_id uuid NULL,
  key                 text NOT NULL,
  name                text NOT NULL,
  channel_group       text NOT NULL,
  sort_order          int NOT NULL DEFAULT 0,
  is_nurture_default  boolean NOT NULL DEFAULT false,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, program_id, id),
  UNIQUE (org_id, program_id, key),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id),
  FOREIGN KEY (org_id, program_id, default_campaign_id) REFERENCES campaign (org_id, program_id, id),
  CONSTRAINT source_bucket_key_format CHECK (key ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  -- Computed rows are never linkable buckets (V3 §2.2). The format check above rules out case variants.
  CONSTRAINT source_bucket_key_not_computed CHECK (
    replace(key, '-', '_') NOT IN ('unattributed', 'direct', 'unregistered_link', 'site_origin_unknown'))
);

CREATE TABLE destination (
  org_id                uuid NOT NULL REFERENCES organization (id),
  id                    uuid NOT NULL,
  name                  text NOT NULL,
  base_url              text NOT NULL CHECK (base_url ~ '^https://[a-z0-9.-]+(/|$)'),
  allowed_path_prefixes text[] NOT NULL DEFAULT '{}',
  is_conversion_endpoint boolean NOT NULL,
  arrival_url_pattern   text NULL,
  landing_url_pattern   text NULL,
  approved_by           uuid NOT NULL REFERENCES auth."user" ("id") ON DELETE RESTRICT,
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  created_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id)
);

CREATE TABLE placement_ref (
  org_id               uuid NOT NULL,
  id                   uuid NOT NULL,
  program_id           uuid NOT NULL,
  source_bucket_id     uuid NOT NULL,
  campaign_id          uuid NULL,
  ref_code             char(7) NOT NULL CHECK (ref_code ~ '^[0-9A-HJKMNP-TV-Z]{7}$'),
  label                text NOT NULL,
  is_universal_default boolean NOT NULL,
  parent_placement_id  uuid NULL,
  angle_tag_id         uuid NULL,
  format_tag_id        uuid NULL,
  published_form       text NOT NULL CHECK (published_form IN ('wrapped', 'direct', 'both')),
  is_nurture           boolean NOT NULL DEFAULT false,
  destination_id       uuid NOT NULL,
  manual_note          text NULL,
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  retired_at           timestamptz NULL,
  version              int NOT NULL DEFAULT 1 CHECK (version >= 1),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, program_id, id),
  UNIQUE (org_id, ref_code),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id),
  FOREIGN KEY (org_id, program_id, source_bucket_id) REFERENCES source_bucket (org_id, program_id, id),
  FOREIGN KEY (org_id, program_id, campaign_id) REFERENCES campaign (org_id, program_id, id),
  FOREIGN KEY (org_id, program_id, parent_placement_id) REFERENCES placement_ref (org_id, program_id, id),
  FOREIGN KEY (org_id, program_id, angle_tag_id) REFERENCES program_tag (org_id, program_id, id),
  FOREIGN KEY (org_id, program_id, format_tag_id) REFERENCES program_tag (org_id, program_id, id),
  FOREIGN KEY (org_id, destination_id) REFERENCES destination (org_id, id),
  CONSTRAINT placement_ref_no_tags_on_default CHECK (
    NOT is_universal_default OR (angle_tag_id IS NULL AND format_tag_id IS NULL)),
  CONSTRAINT placement_ref_retired_at CHECK ((status = 'retired') = (retired_at IS NOT NULL))
);
CREATE UNIQUE INDEX uq_placement_ref_universal_default ON placement_ref (org_id, source_bucket_id)
  WHERE is_universal_default AND status = 'active';
CREATE INDEX placement_ref_program_idx ON placement_ref (org_id, program_id, source_bucket_id);

CREATE TABLE utm_match_rule (
  org_id           uuid NOT NULL,
  id               uuid NOT NULL,
  program_id       uuid NOT NULL,
  utm_source       text NOT NULL,
  utm_medium       text NOT NULL,
  placement_ref_id uuid NOT NULL,
  effective_from   timestamptz NOT NULL,
  created_by       uuid NOT NULL REFERENCES auth."user" ("id") ON DELETE RESTRICT,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, program_id, utm_source, utm_medium, effective_from),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id),
  FOREIGN KEY (org_id, program_id, placement_ref_id) REFERENCES placement_ref (org_id, program_id, id),
  CONSTRAINT utm_match_rule_normalized CHECK (
    utm_source = lower(btrim(utm_source)) AND utm_medium = lower(btrim(utm_medium))
    AND length(utm_source) BETWEEN 1 AND 128 AND length(utm_medium) BETWEEN 1 AND 128)
);

CREATE TABLE short_binding (
  id               uuid PRIMARY KEY,
  host_id          uuid NOT NULL REFERENCES host (id),
  code             text NOT NULL,
  code_kind        text NOT NULL CHECK (code_kind IN ('canonical', 'alias')),
  org_id           uuid NOT NULL,
  placement_ref_id uuid NOT NULL,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  schedule_json    jsonb NOT NULL CHECK (jsonb_typeof(schedule_json) = 'object'),
  version          int NOT NULL DEFAULT 1 CHECK (version >= 1),
  -- Global per host, never per tenant: two tenants cannot both own a code on a shared host.
  CONSTRAINT uq_short_binding_host_code UNIQUE (host_id, code),
  FOREIGN KEY (org_id, placement_ref_id) REFERENCES placement_ref (org_id, id),
  CONSTRAINT short_binding_code_format CHECK (
    (code_kind = 'canonical' AND code ~ '^[0-9A-HJKMNP-TV-Z]{7}$')
    OR (code_kind = 'alias' AND length(code) <= 128
        AND code ~ '^([a-z0-9-]+/)?[a-z0-9][a-z0-9_.-]*$'
        AND upper(code) !~ '^[0-9A-HJKMNP-TV-Z]{7}$')),
  CONSTRAINT short_binding_reserved_segment CHECK (split_part(lower(code), '/', 1) NOT IN (
    'admin', 'api', 'health', 'privacy', 'terms', '.well-known', 'robots.txt', 'favicon.ico',
    'bio', 'v1', 'static', 'assets', '_next'))
);
CREATE INDEX short_binding_placement_idx ON short_binding (org_id, placement_ref_id);

CREATE TABLE link_version (
  org_id           uuid NOT NULL,
  id               uuid NOT NULL,
  placement_ref_id uuid NOT NULL,
  version          int NOT NULL CHECK (version >= 1),
  destination_url  text NOT NULL,
  campaign_id      uuid NULL,
  source_bucket_id uuid NOT NULL,
  angle_tag_key    text NULL,
  format_tag_key   text NULL,
  effective_from   timestamptz NOT NULL,
  effective_to     timestamptz NULL,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, placement_ref_id, version),
  FOREIGN KEY (org_id, placement_ref_id) REFERENCES placement_ref (org_id, id),
  FOREIGN KEY (org_id, campaign_id) REFERENCES campaign (org_id, id),
  FOREIGN KEY (org_id, source_bucket_id) REFERENCES source_bucket (org_id, id),
  CONSTRAINT link_version_period CHECK (effective_to IS NULL OR effective_to >= effective_from)
);

CREATE TABLE cost_entry (
  org_id                    uuid NOT NULL,
  id                        uuid NOT NULL,
  program_id                uuid NOT NULL,
  scope_kind                text NOT NULL CHECK (scope_kind IN ('source_bucket', 'placement_ref', 'campaign', 'shared_overhead')),
  source_bucket_id          uuid NULL,
  placement_ref_id          uuid NULL,
  campaign_id               uuid NULL,
  drop_key                  text NULL,
  period_start              date NOT NULL,
  period_end                date NOT NULL,
  entry_kind                text NOT NULL CHECK (entry_kind IN ('preset', 'actual')),
  allocation_mode           text NOT NULL CHECK (allocation_mode IN ('additive', 'carve_out')),
  replaces_preset           boolean NOT NULL DEFAULT false,
  cash_cents                bigint NOT NULL CHECK (cash_cents >= 0),
  labor_minutes             int NOT NULL CHECK (labor_minutes >= 0),
  labor_rate_cents_snapshot int NULL CHECK (labor_rate_cents_snapshot >= 0),
  in_kind_cents             bigint NOT NULL DEFAULT 0 CHECK (in_kind_cents >= 0),
  -- Labor is minutes x hourly rate, rounded half up to the cent in integer arithmetic.
  loaded_cents              bigint GENERATED ALWAYS AS (
                              cash_cents
                              + ((labor_minutes::bigint * COALESCE(labor_rate_cents_snapshot, 0)::bigint + 30) / 60)
                              + in_kind_cents) STORED,
  currency                  char(3) NOT NULL,
  status                    text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded')),
  superseded_by_id          uuid NULL,
  provenance                text NOT NULL CHECK (provenance IN (
                              'first_party', 'edge_measured', 'origin_measured', 'platform_reported',
                              'client_supplied', 'linkedin_api', 'estimated')),
  note                      text NULL,
  created_at                timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id),
  FOREIGN KEY (org_id, program_id, source_bucket_id) REFERENCES source_bucket (org_id, program_id, id),
  FOREIGN KEY (org_id, program_id, placement_ref_id) REFERENCES placement_ref (org_id, program_id, id),
  FOREIGN KEY (org_id, program_id, campaign_id) REFERENCES campaign (org_id, program_id, id),
  -- Deferred: V3 §5.4 marks the old row superseded before the replacement row exists.
  FOREIGN KEY (org_id, superseded_by_id) REFERENCES cost_entry (org_id, id) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT cost_entry_period CHECK (period_start <= period_end),
  CONSTRAINT cost_entry_labor_rate CHECK (labor_minutes = 0 OR labor_rate_cents_snapshot IS NOT NULL),
  CONSTRAINT cost_entry_drop_key CHECK (scope_kind <> 'shared_overhead' OR drop_key IS NOT NULL),
  CONSTRAINT cost_entry_scope_target CHECK (
    (source_bucket_id IS NOT NULL) = (scope_kind = 'source_bucket')
    AND (placement_ref_id IS NOT NULL) = (scope_kind = 'placement_ref')
    AND (campaign_id IS NOT NULL) = (scope_kind = 'campaign')),
  CONSTRAINT cost_entry_superseded CHECK (status = 'superseded' OR superseded_by_id IS NULL)
);
CREATE UNIQUE INDEX uq_cost_entry_active ON cost_entry (
  org_id, program_id, scope_kind, source_bucket_id, placement_ref_id, campaign_id, drop_key,
  period_start, period_end, entry_kind) NULLS NOT DISTINCT WHERE status = 'active';

-- ---------------------------------------------------------------------------------------------
-- 6. Subjects and erasure
-- ---------------------------------------------------------------------------------------------
CREATE TABLE subject (
  org_id                uuid NOT NULL REFERENCES organization (id),
  id                    uuid NOT NULL,
  identity_namespace    text NOT NULL CHECK (identity_namespace ~ '^[a-z0-9_.-]{1,64}$'),
  external_subject_id   text NOT NULL,
  hmac_key_version      int NOT NULL CHECK (hmac_key_version >= 1),
  ledger_hash           text NULL CHECK (ledger_hash ~ '^el_v[0-9]+_[0-9a-f]{64}$'),
  continuity_group_id   uuid NULL,
  series_key            text NULL,
  is_returning          boolean NULL,
  first_seen_program_id uuid NOT NULL,
  referrer_subject_id   uuid NULL,
  opted_out_at          timestamptz NULL,
  deleted_at            timestamptz NULL,
  delete_by             timestamptz NULL,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, identity_namespace, external_subject_id),
  FOREIGN KEY (org_id, first_seen_program_id) REFERENCES program (org_id, id),
  CONSTRAINT subject_referrer_fk FOREIGN KEY (org_id, referrer_subject_id) REFERENCES subject (org_id, id)
    ON DELETE SET NULL (referrer_subject_id),
  -- An email address is never an acceptable pseudonym.
  CONSTRAINT subject_external_id_opaque CHECK (
    length(external_subject_id) BETWEEN 1 AND 128 AND position('@' IN external_subject_id) = 0)
);
CREATE INDEX subject_ledger_hash_idx ON subject (org_id, ledger_hash) WHERE ledger_hash IS NOT NULL;
CREATE INDEX subject_referrer_idx ON subject (org_id, referrer_subject_id) WHERE referrer_subject_id IS NOT NULL;

CREATE TABLE erasure_tombstone (
  org_id             uuid NOT NULL REFERENCES organization (id),
  ledger_hash        text NOT NULL CHECK (ledger_hash ~ '^el_v[0-9]+_[0-9a-f]{64}$'),
  identity_namespace text NOT NULL,
  erased_at          timestamptz NOT NULL,
  reason             text NOT NULL CHECK (reason = 'erased'),  -- opt-out never writes a tombstone
  PRIMARY KEY (org_id, ledger_hash)
);

CREATE TABLE series_cohort_membership (
  org_id              uuid NOT NULL,
  id                  uuid NOT NULL,
  series_key          text NOT NULL,
  cohort_key          text NOT NULL,
  program_id          uuid NOT NULL,
  origin_bucket_id    uuid NULL,
  is_returning        boolean NOT NULL,
  referrer_cohort_key text NULL,
  stage_outcomes_json jsonb NOT NULL DEFAULT '{}',
  ledger_hash         text NULL,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, series_key, cohort_key, program_id),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id),
  FOREIGN KEY (org_id, program_id, origin_bucket_id) REFERENCES source_bucket (org_id, program_id, id)
);

-- ---------------------------------------------------------------------------------------------
-- 7. Connections, API keys, audit, rate limits
-- ---------------------------------------------------------------------------------------------
CREATE TABLE connection (
  org_id                   uuid NOT NULL REFERENCES organization (id),
  id                       uuid NOT NULL,
  program_id               uuid NULL,
  connector_type           text NOT NULL,
  display_name             text NOT NULL,
  capability_manifest_json jsonb NOT NULL CHECK (jsonb_typeof(capability_manifest_json) = 'object'),
  config_json              jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(config_json) = 'object'),
  status                   text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'error', 'disabled')),
  last_sync_at             timestamptz NULL,
  last_test_status         text NULL CHECK (last_test_status IN ('pending', 'ok', 'failed')),
  last_test_at             timestamptz NULL,
  last_error_class         text NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id)
);
CREATE INDEX connection_id_idx ON connection (id);

CREATE TABLE connection_secret (
  org_id            uuid NOT NULL,
  connection_id     uuid NOT NULL,
  secret_name       text NOT NULL CHECK (position('|' IN secret_name) = 0),
  provider          text NOT NULL CHECK (position('|' IN provider) = 0),
  key_version       int NOT NULL CHECK (key_version >= 1),
  wrap_key_version  int NOT NULL CHECK (wrap_key_version >= 0),
  ephemeral_pub_key bytea NOT NULL CHECK (octet_length(ephemeral_pub_key) = 32),
  wrap_nonce        bytea NOT NULL CHECK (octet_length(wrap_nonce) = 12),
  wrapped_dek       bytea NOT NULL CHECK (octet_length(wrapped_dek) = 48),
  ciphertext_nonce  bytea NOT NULL CHECK (octet_length(ciphertext_nonce) = 12),
  ciphertext        bytea NOT NULL CHECK (octet_length(ciphertext) >= 16),
  aad_canonical     text NOT NULL,
  last_four         text NOT NULL CHECK (length(last_four) <= 4),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, connection_id, secret_name),
  FOREIGN KEY (org_id, connection_id) REFERENCES connection (org_id, id),
  -- Binds the ciphertext to its row: an envelope copied to another tenant or connection is refused.
  CONSTRAINT connection_secret_aad CHECK (aad_canonical =
    org_id::text || '|' || connection_id::text || '|' || secret_name || '|' || provider || '|'
    || key_version::text || '|' || wrap_key_version::text)
);

CREATE TABLE sync_stream (
  org_id           uuid NOT NULL,
  id               uuid NOT NULL,
  connection_id    uuid NOT NULL,
  stream_key       text NOT NULL,
  cursor_json      jsonb NOT NULL DEFAULT '{}',
  status           text NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'running', 'error')),
  last_success_at  timestamptz NULL,
  last_error_class text NULL,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, connection_id, stream_key),
  FOREIGN KEY (org_id, connection_id) REFERENCES connection (org_id, id)
);

CREATE TABLE external_object (
  org_id             uuid NOT NULL,
  id                 uuid NOT NULL,
  connection_id      uuid NOT NULL,
  object_type        text NOT NULL,
  external_id        text NOT NULL,
  parent_external_id text NULL,
  published_at       timestamptz NULL,
  metadata_json      jsonb NOT NULL DEFAULT '{}',
  provenance         text NOT NULL CHECK (provenance IN (
                       'first_party', 'edge_measured', 'origin_measured', 'platform_reported',
                       'client_supplied', 'linkedin_api', 'estimated')),
  delete_by          timestamptz NULL,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, connection_id, object_type, external_id),
  FOREIGN KEY (org_id, connection_id) REFERENCES connection (org_id, id)
);

CREATE TABLE metric_snapshot (
  org_id             uuid NOT NULL,
  id                 uuid NOT NULL,
  connection_id      uuid NOT NULL,
  external_object_id uuid NULL,
  metric_key         text NOT NULL,
  metric_value       numeric NOT NULL,
  window_start       timestamptz NOT NULL,
  window_end         timestamptz NOT NULL,
  observed_at        timestamptz NOT NULL,
  provisional        boolean NOT NULL,
  provenance         text NOT NULL CHECK (provenance IN (
                       'first_party', 'edge_measured', 'origin_measured', 'platform_reported',
                       'client_supplied', 'linkedin_api', 'estimated')),
  delete_by          timestamptz NULL,
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, connection_id) REFERENCES connection (org_id, id),
  FOREIGN KEY (org_id, external_object_id) REFERENCES external_object (org_id, id),
  CONSTRAINT metric_snapshot_window CHECK (window_start <= window_end)
);
CREATE INDEX metric_snapshot_lookup_idx ON metric_snapshot (org_id, connection_id, metric_key, observed_at);

CREATE TABLE api_key (
  org_id             uuid NOT NULL REFERENCES organization (id),
  id                 uuid NOT NULL,
  program_id         uuid NULL,
  connector_id       uuid NULL,
  key_prefix         text NOT NULL UNIQUE CHECK (key_prefix ~ '^[0-9a-z]{8}$'),
  key_hash           text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  signing_secret_enc bytea NULL CHECK (octet_length(signing_secret_enc) = 62),
  scope              text NOT NULL CHECK (scope IN ('ingest', 'query', 'mcp', 'registry')),
  last_four          text NOT NULL CHECK (length(last_four) <= 4),
  expires_at         timestamptz NULL,
  revoked_at         timestamptz NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id),
  FOREIGN KEY (org_id, connector_id) REFERENCES connection (org_id, id),
  CONSTRAINT api_key_ingest_needs_connector CHECK (scope <> 'ingest' OR connector_id IS NOT NULL)
);

CREATE TABLE audit_log (
  org_id           uuid NOT NULL REFERENCES organization (id),
  id               uuid NOT NULL,
  actor_type       text NOT NULL CHECK (actor_type IN ('user', 'api_key', 'system')),
  actor_user_id    uuid NULL REFERENCES auth."user" ("id") ON DELETE RESTRICT,
  actor_api_key_id uuid NULL,
  action           text NOT NULL CHECK (action IN (
                     'incomplete.export', 'incomplete.reminder', 'incomplete.access_denied', 'secret.rotated',
                     'privacy_mode.changed', 'review_window.changed', 'role.changed', 'role.denied',
                     'erasure.requested', 'link.retired', 'program.state_changed', 'cost.superseded', 'cycle.sealed')),
  target_type      text NOT NULL,
  target_id        text NOT NULL,
  row_count        int NULL CHECK (row_count >= 0),
  reason           text NULL,
  metadata_json    jsonb NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, actor_api_key_id) REFERENCES api_key (org_id, id) ON DELETE RESTRICT,
  CONSTRAINT audit_log_actor CHECK (
    (actor_type = 'user') = (actor_user_id IS NOT NULL)
    AND (actor_type = 'api_key') = (actor_api_key_id IS NOT NULL))
);
CREATE INDEX audit_log_created_idx ON audit_log (org_id, created_at DESC, id DESC);

CREATE TABLE rate_limit_bucket (
  org_id       uuid NOT NULL REFERENCES organization (id),
  bucket_key   text NOT NULL,
  window_start timestamptz NOT NULL,
  count        int NOT NULL CHECK (count >= 0),
  expires_at   timestamptz NOT NULL,
  PRIMARY KEY (org_id, bucket_key, window_start)
);
CREATE INDEX rate_limit_bucket_expiry_idx ON rate_limit_bucket (expires_at);

-- ---------------------------------------------------------------------------------------------
-- 8. Events (monthly UTC range partitions)
--    No foreign key to organization: count_default_partition_rows() must be able to surface rows
--    that carry a bogus org_id instead of the insert failing silently upstream.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE event (
  org_id          uuid NOT NULL,
  occurred_at     timestamptz NOT NULL,
  id              uuid NOT NULL,
  event_id        text NOT NULL CHECK (length(event_id) BETWEEN 1 AND 128),
  event_type      text NOT NULL CHECK (event_type IN (
                    'arrival', 'touch.bound', 'stage.entered', 'stage.progress',
                    'daily_totals', 'reminder.assigned', 'subject.deleted')),
  schema_version  int NOT NULL,
  program_id      uuid NULL,
  connector_id    uuid NULL,
  subject_id      uuid NULL,  -- deliberately no foreign key: nulled by erasure.process and opt-out
  click_origin    text NOT NULL DEFAULT 'none' CHECK (click_origin IN ('edge_redirect', 'origin_arrival', 'none')),
  carry           boolean NOT NULL DEFAULT false,
  traffic_class   text NOT NULL DEFAULT 'unknown'
                    CHECK (traffic_class IN ('human', 'bot', 'preview', 'prefetch', 'unknown')),
  device_class    text NOT NULL DEFAULT 'unknown'
                    CHECK (device_class IN ('mobile', 'tablet', 'desktop', 'webview', 'unknown')),
  ref_code        text NULL,
  click_id        text NULL CHECK (click_id ~ '^[0-9a-f]{12}$'),
  ref_integrity   text NULL CHECK (ref_integrity IN ('signed_click', 'origin_signed', 'registry_bare', 'utm_only')),
  registry_status text NULL CHECK (registry_status IN ('verified', 'unverified', 'retired', 'expired', 'invalid_sig')),
  link_version_id uuid NULL,
  payload_json    jsonb NOT NULL,
  provenance      text NOT NULL CHECK (provenance IN (
                    'first_party', 'edge_measured', 'origin_measured', 'platform_reported',
                    'client_supplied', 'linkedin_api', 'estimated')),
  delete_by       timestamptz NULL,
  PRIMARY KEY (org_id, occurred_at, id),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id),
  FOREIGN KEY (org_id, connector_id) REFERENCES connection (org_id, id),
  FOREIGN KEY (org_id, link_version_id) REFERENCES link_version (org_id, id),
  -- V3 §3.4: only an origin arrival that carries a click_id can be a carry.
  CONSTRAINT event_carry CHECK (NOT carry OR (click_origin = 'origin_arrival' AND click_id IS NOT NULL)),
  CONSTRAINT event_payload_no_raw_identity CHECK (
    NOT jsonb_path_exists(payload_json, '$.**.external_subject_id')
    AND NOT jsonb_path_exists(payload_json, '$.**.referrer_subject_id')
    AND payload_json::text !~* '[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+')
) PARTITION BY RANGE (occurred_at);
CREATE INDEX event_program_idx ON event (org_id, program_id, occurred_at);
CREATE INDEX event_subject_idx ON event (org_id, subject_id) WHERE subject_id IS NOT NULL;

CREATE TABLE event_dedupe (
  org_id           uuid NOT NULL,
  bucket_month     date NOT NULL CHECK (EXTRACT(day FROM bucket_month) = 1),
  source_namespace text NOT NULL,
  dedupe_key       text NOT NULL,
  subject_id_hash  text NULL,
  expires_at       timestamptz NOT NULL,
  PRIMARY KEY (org_id, bucket_month, source_namespace, dedupe_key)
) PARTITION BY RANGE (bucket_month);
CREATE INDEX event_dedupe_subject_idx ON event_dedupe (org_id, subject_id_hash) WHERE subject_id_hash IS NOT NULL;
CREATE INDEX event_dedupe_expiry_idx ON event_dedupe (expires_at);

-- 24 fixed UTC months starting at REF_EPOCH (2026-01-01), before which no signed ref can exist.
-- Fixed bounds keep every environment identical; db-maintain-partitions extends the range.
DO $$
DECLARE
  m date;
BEGIN
  FOR i IN 0..23 LOOP
    m := (DATE '2026-01-01' + make_interval(months => i))::date;
    EXECUTE format(
      'CREATE TABLE public.%I PARTITION OF public.event FOR VALUES FROM (%L) TO (%L)',
      'event_' || to_char(m, 'YYYY_MM'),
      to_char(m, 'YYYY-MM-DD') || ' 00:00:00+00',
      to_char(m + interval '1 month', 'YYYY-MM-DD') || ' 00:00:00+00');
    EXECUTE format(
      'CREATE TABLE public.%I PARTITION OF public.event_dedupe FOR VALUES FROM (%L) TO (%L)',
      'event_dedupe_' || to_char(m, 'YYYY_MM'),
      to_char(m, 'YYYY-MM-DD'),
      to_char(m + interval '1 month', 'YYYY-MM-DD'));
  END LOOP;
END
$$;
CREATE TABLE event_default PARTITION OF event DEFAULT;
CREATE TABLE event_dedupe_default PARTITION OF event_dedupe DEFAULT;

CREATE TABLE origin_daily_total (
  org_id            uuid NOT NULL,
  program_id        uuid NOT NULL,
  day               date NOT NULL,
  connector_id      uuid NOT NULL,
  timezone          text NOT NULL,
  sent_at           timestamptz NOT NULL,
  arrivals_count    bigint NOT NULL CHECK (arrivals_count >= 0),
  binds_count       bigint NOT NULL CHECK (binds_count >= 0),
  opt_outs_count    bigint NOT NULL CHECK (opt_outs_count >= 0),
  stage_counts_json jsonb NOT NULL,
  error_counts_json jsonb NOT NULL,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, program_id, day, connector_id),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id),
  FOREIGN KEY (org_id, connector_id) REFERENCES connection (org_id, id)
);

CREATE TABLE message_hash_log (
  org_id             uuid NOT NULL,
  id                 uuid NOT NULL,
  connection_id      uuid NOT NULL,
  program_id         uuid NOT NULL,
  sg_message_id_hash text NOT NULL CHECK (sg_message_id_hash ~ '^[0-9a-f]{64}$'),
  hmac_key_version   int NOT NULL,
  last_event_type    text NOT NULL,
  occurred_at        timestamptz NOT NULL,
  delete_by          timestamptz NOT NULL,
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, connection_id) REFERENCES connection (org_id, id),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id),
  -- 30 days expressed in hours so a session time zone with DST cannot shift the limit.
  CONSTRAINT message_hash_log_ttl CHECK (delete_by > occurred_at AND delete_by <= occurred_at + interval '720 hours')
);
CREATE INDEX message_hash_log_lookup_idx ON message_hash_log (org_id, connection_id, sg_message_id_hash);
CREATE INDEX message_hash_log_expiry_idx ON message_hash_log (delete_by);

-- ---------------------------------------------------------------------------------------------
-- 9. Touches, conversions, attribution
-- ---------------------------------------------------------------------------------------------
CREATE TABLE touch (
  org_id                  uuid NOT NULL,
  id                      uuid NOT NULL,
  program_id              uuid NOT NULL,
  subject_id              uuid NOT NULL,
  placement_ref_id        uuid NULL,
  link_version_id         uuid NULL,
  parent_placement_ref_id uuid NULL,
  parent_link_version_id  uuid NULL,
  click_id                text NULL CHECK (click_id ~ '^[0-9a-f]{12}$'),
  touch_type              text NOT NULL CHECK (touch_type IN ('click', 'relay', 'referral', 'utm_only')),
  touch_class             text NOT NULL CHECK (touch_class IN ('click', 'shared')),
  click_origin            text NOT NULL CHECK (click_origin IN ('edge_redirect', 'origin_arrival', 'none')),
  capture_hint_position   text NULL,  -- informational; attribution ignores it
  carried_by              text NOT NULL CHECK (carried_by IN ('url', 'login_state', 'cookie', 'inline_conversion')),
  ref_integrity           text NOT NULL CHECK (ref_integrity IN ('signed_click', 'origin_signed', 'registry_bare', 'utm_only')),
  mixed_integrity         boolean NOT NULL DEFAULT false,
  registry_status         text NOT NULL CHECK (registry_status IN ('verified', 'unverified', 'retired', 'expired', 'invalid_sig')),
  is_nurture              boolean NOT NULL,
  utm_json                jsonb NULL,
  arrived_at              timestamptz NOT NULL,
  bound_at                timestamptz NOT NULL,
  delete_by               timestamptz NULL,
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id),
  FOREIGN KEY (org_id, subject_id) REFERENCES subject (org_id, id),
  FOREIGN KEY (org_id, program_id, placement_ref_id) REFERENCES placement_ref (org_id, program_id, id),
  FOREIGN KEY (org_id, link_version_id) REFERENCES link_version (org_id, id),
  FOREIGN KEY (org_id, program_id, parent_placement_ref_id) REFERENCES placement_ref (org_id, program_id, id),
  FOREIGN KEY (org_id, parent_link_version_id) REFERENCES link_version (org_id, id),
  CONSTRAINT touch_click_needs_placement CHECK (placement_ref_id IS NOT NULL OR click_id IS NULL)
);
-- Insert contract (V3 §3.4): try touch_class 'click' inside a SAVEPOINT; on 23505 from
-- uq_touch_single_click roll back to it and retry as 'shared'; 23505 from uq_touch_subject_click
-- on the retry means the same subject re-sent the same click.
CREATE UNIQUE INDEX uq_touch_single_click ON touch (org_id, program_id, placement_ref_id, click_id)
  WHERE click_id IS NOT NULL AND touch_class = 'click';
CREATE UNIQUE INDEX uq_touch_subject_click ON touch (org_id, program_id, subject_id, placement_ref_id, click_id)
  WHERE click_id IS NOT NULL;
CREATE UNIQUE INDEX uq_touch_bare_or_utm ON touch (
  org_id, program_id, subject_id, placement_ref_id,
  (coalesce(utm_json->>'source', '')), (coalesce(utm_json->>'medium', '')), arrived_at, carried_by)
  NULLS NOT DISTINCT WHERE click_id IS NULL;

CREATE TABLE conversion (
  org_id                    uuid NOT NULL,
  id                        uuid NOT NULL,
  program_id                uuid NOT NULL,
  subject_id                uuid NOT NULL,
  stage_id                  uuid NOT NULL,
  occurrence_seq            int NOT NULL DEFAULT 1 CHECK (occurrence_seq >= 1),
  instance_key              text NOT NULL DEFAULT 'default' CHECK (instance_key <> ''),
  entered_at                timestamptz NOT NULL,
  current_state             text NOT NULL CHECK (current_state IN ('active', 'withdrawn', 'declined', 'deferred', 'reversed')),
  completed_section_keys    text[] NOT NULL DEFAULT '{}',
  current_section_key       text NULL,
  furthest_section_position int NULL,
  last_active_at            timestamptz NULL,
  self_reported_source      text NULL,
  is_returning              boolean NULL,
  delete_by                 timestamptz NULL,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, program_id, id),
  UNIQUE (org_id, program_id, subject_id, stage_id, instance_key),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id),
  FOREIGN KEY (org_id, subject_id) REFERENCES subject (org_id, id),
  FOREIGN KEY (org_id, program_id, stage_id) REFERENCES program_stage (org_id, program_id, id)
);
CREATE INDEX conversion_subject_idx ON conversion (org_id, subject_id);
CREATE INDEX conversion_stage_idx ON conversion (org_id, program_id, stage_id, current_state);

CREATE TABLE attribution_run (
  org_id              uuid NOT NULL,
  id                  uuid NOT NULL,
  program_id          uuid NOT NULL,
  model_version       text NOT NULL,
  code_sha            text NOT NULL,
  window_days         int NOT NULL CHECK (window_days IN (7, 30, 60)),
  ingestion_watermark timestamptz NOT NULL,
  status              text NOT NULL CHECK (status IN ('running', 'committed', 'failed', 'superseded')),
  started_at          timestamptz NOT NULL,
  committed_at        timestamptz NULL,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, program_id, id),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id)
);

ALTER TABLE program
  ADD CONSTRAINT program_active_attribution_run_fk FOREIGN KEY (org_id, id, active_attribution_run_id)
  REFERENCES attribution_run (org_id, program_id, id) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE attribution_credit (
  org_id           uuid NOT NULL,
  run_id           uuid NOT NULL,
  id               uuid NOT NULL,
  program_id       uuid NOT NULL,
  conversion_id    uuid NOT NULL,
  view             text NOT NULL CHECK (view IN ('first_touch', 'last_touch', 'linear', 'position_40_20_40', 'time_decay_7d')),
  credit_kind      text NOT NULL CHECK (credit_kind IN ('attributed', 'unattributed', 'unregistered_utm', 'relay_origin_unknown')),
  touch_id         uuid NULL,  -- no foreign key: opt-out deletes touches before the rerun replaces credits
  source_bucket_id uuid NULL,
  placement_ref_id uuid NULL,
  campaign_id      uuid NULL,
  ref_integrity    text NULL CHECK (ref_integrity IN ('signed_click', 'origin_signed', 'registry_bare', 'utm_only')),
  mixed_integrity  boolean NOT NULL DEFAULT false,
  credit_micros    integer NOT NULL CHECK (credit_micros >= 0 AND credit_micros <= 1000000),
  PRIMARY KEY (org_id, run_id, id),
  FOREIGN KEY (org_id, program_id, run_id) REFERENCES attribution_run (org_id, program_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, program_id, conversion_id) REFERENCES conversion (org_id, program_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, program_id, source_bucket_id) REFERENCES source_bucket (org_id, program_id, id),
  FOREIGN KEY (org_id, program_id, placement_ref_id) REFERENCES placement_ref (org_id, program_id, id),
  FOREIGN KEY (org_id, program_id, campaign_id) REFERENCES campaign (org_id, program_id, id),
  CONSTRAINT attribution_credit_residual_has_no_target CHECK (
    credit_kind = 'attributed'
    OR (source_bucket_id IS NULL AND placement_ref_id IS NULL AND campaign_id IS NULL)),
  CONSTRAINT attribution_credit_unattributed CHECK (
    credit_kind <> 'unattributed' OR (touch_id IS NULL AND credit_micros = 1000000))
);
CREATE INDEX attribution_credit_conversion_idx ON attribution_credit (org_id, conversion_id);

-- ---------------------------------------------------------------------------------------------
-- 10. Rollups
-- ---------------------------------------------------------------------------------------------
CREATE TABLE rollup_daily (
  id                   uuid PRIMARY KEY,
  org_id               uuid NOT NULL,
  program_id           uuid NOT NULL,
  day                  date NOT NULL,
  source_bucket_id     uuid NULL,
  placement_ref_id     uuid NULL,
  campaign_id          uuid NULL,
  click_origin         text NOT NULL CHECK (click_origin IN ('edge_redirect', 'origin_arrival', 'none')),
  provenance           text NOT NULL CHECK (provenance IN (
                         'first_party', 'edge_measured', 'origin_measured', 'platform_reported',
                         'client_supplied', 'linkedin_api', 'estimated')),
  edge_clicks          bigint NOT NULL DEFAULT 0 CHECK (edge_clicks >= 0),
  origin_arrivals      bigint NOT NULL DEFAULT 0 CHECK (origin_arrivals >= 0),
  carry_hits           bigint NOT NULL DEFAULT 0 CHECK (carry_hits >= 0),
  shared_touches       bigint NOT NULL DEFAULT 0 CHECK (shared_touches >= 0),
  unknown_ref_hits     bigint NOT NULL DEFAULT 0 CHECK (unknown_ref_hits >= 0),
  conversions_by_stage jsonb NOT NULL DEFAULT '{}',
  cost_status          text NOT NULL DEFAULT 'uncosted' CHECK (cost_status IN ('actual', 'preset', 'uncosted')),
  cash_cents           bigint NULL,
  loaded_cents         bigint NULL,
  partial_cost         boolean NOT NULL DEFAULT false,
  actual_partial       boolean NOT NULL DEFAULT false,
  delete_by            timestamptz NULL,
  CONSTRAINT uq_rollup_daily_key UNIQUE NULLS NOT DISTINCT (
    org_id, program_id, day, source_bucket_id, placement_ref_id, campaign_id, click_origin, provenance),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id),
  FOREIGN KEY (org_id, program_id, source_bucket_id) REFERENCES source_bucket (org_id, program_id, id),
  FOREIGN KEY (org_id, program_id, placement_ref_id) REFERENCES placement_ref (org_id, program_id, id),
  FOREIGN KEY (org_id, program_id, campaign_id) REFERENCES campaign (org_id, program_id, id),
  -- Honest cost: uncosted is unavailable (NULL), never a zero that looks like a measurement.
  CONSTRAINT rollup_daily_uncosted_is_null CHECK (
    (cost_status = 'uncosted') = (cash_cents IS NULL AND loaded_cents IS NULL)
    AND (cash_cents IS NULL) = (loaded_cents IS NULL)),
  -- Each click counter belongs to exactly one measurement point.
  CONSTRAINT rollup_daily_click_origin_split CHECK (
    (edge_clicks = 0 OR click_origin = 'edge_redirect')
    AND (origin_arrivals = 0 OR click_origin = 'origin_arrival'))
);

CREATE TABLE rollup_sealed (
  org_id          uuid NOT NULL,
  id              uuid NOT NULL,
  program_id      uuid NOT NULL,
  sealed_at       timestamptz NOT NULL,
  checksum_sha256 text NOT NULL CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  payload_json    jsonb NOT NULL,
  -- Allowlist: provider-restricted and estimated data can never enter a permanent rollup.
  provenance      text NOT NULL CHECK (provenance IN ('first_party', 'edge_measured', 'origin_measured', 'client_supplied')),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id)
);

-- ---------------------------------------------------------------------------------------------
-- 11. Contacts and later-phase tables
--     V3 fixes only "(org_id, id) tenant table" for the last six; columns beyond that are minimal.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE contact_lead (
  org_id          uuid NOT NULL REFERENCES organization (id),
  id              uuid NOT NULL,
  email_enc       bytea NOT NULL,
  name_enc        bytea NULL,
  consent_at      timestamptz NOT NULL,
  consent_channel text NOT NULL,
  opted_out_at    timestamptz NULL,
  unsubscribed_at timestamptz NULL,
  last_click_at   timestamptz NULL,
  warmth_tier     text NULL,
  delete_by       timestamptz NULL,
  PRIMARY KEY (org_id, id)
);

CREATE TABLE partner (
  org_id               uuid NOT NULL REFERENCES organization (id),
  id                   uuid NOT NULL,
  name                 text NOT NULL,
  business_contact_enc bytea NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id)
);

CREATE TABLE segment (
  org_id          uuid NOT NULL REFERENCES organization (id),
  id              uuid NOT NULL,
  program_id      uuid NULL,
  key             text NOT NULL,
  name            text NOT NULL,
  definition_json jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id)
);

CREATE TABLE experiment (
  org_id      uuid NOT NULL,
  id          uuid NOT NULL,
  program_id  uuid NOT NULL,
  key         text NOT NULL,
  name        text NOT NULL,
  config_json jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, program_id, key),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id)
);

CREATE TABLE assignment (
  org_id        uuid NOT NULL,
  id            uuid NOT NULL,
  experiment_id uuid NOT NULL,
  subject_id    uuid NOT NULL,
  arm           text NOT NULL,
  assigned_at   timestamptz NOT NULL,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, experiment_id, subject_id),
  FOREIGN KEY (org_id, experiment_id) REFERENCES experiment (org_id, id),
  FOREIGN KEY (org_id, subject_id) REFERENCES subject (org_id, id) ON DELETE CASCADE  -- never blocks erasure
);

CREATE TABLE insight (
  org_id     uuid NOT NULL,
  id         uuid NOT NULL,
  program_id uuid NOT NULL,
  kind       text NOT NULL,
  body_json  jsonb NOT NULL,
  provenance text NOT NULL CHECK (provenance IN (
               'first_party', 'edge_measured', 'origin_measured', 'platform_reported',
               'client_supplied', 'linkedin_api', 'estimated')),
  delete_by  timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id)
);

CREATE TABLE learning (
  org_id     uuid NOT NULL,
  id         uuid NOT NULL,
  program_id uuid NOT NULL,
  title      text NOT NULL,
  body       text NOT NULL,
  created_by uuid NOT NULL REFERENCES auth."user" ("id") ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, program_id) REFERENCES program (org_id, id)
);

-- ---------------------------------------------------------------------------------------------
-- 12. Non-tenant infrastructure tables (no org_id, no RLS, narrow grants)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE r2_replay_object (
  bucket_prefix     text NOT NULL,
  object_key        text NOT NULL,
  etag              text NOT NULL,
  status            text NOT NULL CHECK (status IN ('processing', 'completed', 'failed')),
  attempts          int NOT NULL DEFAULT 1,
  processed_count   int NOT NULL DEFAULT 0,
  quarantined_count int NOT NULL DEFAULT 0,
  last_error_class  text NULL,
  first_seen_at     timestamptz NOT NULL DEFAULT now(),
  processed_at      timestamptz NULL,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bucket_prefix, object_key, etag)
);

CREATE TABLE edge_unknown_ref_daily (
  host_id    uuid NOT NULL,
  day        date NOT NULL,
  hit_count  bigint NOT NULL DEFAULT 0 CHECK (hit_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (host_id, day)
);

-- ---------------------------------------------------------------------------------------------
-- 13. Trigger functions
--     All SECURITY INVOKER: they see only what the caller's RLS context allows.
-- ---------------------------------------------------------------------------------------------

-- V3 §5.2. While a review window is open nobody may hold reviewer together with outreach or export
-- access on the same program, through any mix of membership and program_role_grant.
--
-- BEFORE triggers on purpose: the FOR UPDATE lock is taken ahead of the foreign key check's
-- FOR KEY SHARE, so two concurrent grants queue instead of deadlocking on a lock upgrade.
CREATE FUNCTION enforce_review_window_mutex() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_program_id uuid;
  v_active boolean;
  v_new_reviewer boolean;
  v_new_contact boolean;
BEGIN
  IF TG_TABLE_NAME = 'program' THEN
    PERFORM 1 FROM program p WHERE p.org_id = NEW.org_id AND p.id = NEW.id FOR UPDATE;
    IF EXISTS (
      SELECT 1
      FROM membership m
      JOIN program_role_grant g ON g.org_id = m.org_id AND g.user_id = m.user_id
      WHERE m.org_id = NEW.org_id AND g.program_id = NEW.id
        AND ((m.role = 'reviewer' AND (g.role = 'outreach' OR g.can_export_contacts))
          OR (g.role = 'reviewer' AND (m.role = 'outreach' OR m.can_export_contacts)))
    ) THEN
      RAISE EXCEPTION 'review window cannot open while a user holds both reviewer and outreach access'
        USING ERRCODE = '23514', CONSTRAINT = 'enforce_review_window_mutex', TABLE = 'program';
    END IF;
    RETURN NEW;
  END IF;

  v_new_reviewer := NEW.role = 'reviewer';
  v_new_contact := NEW.role = 'outreach' OR NEW.can_export_contacts;

  IF TG_TABLE_NAME = 'membership' THEN
    PERFORM p.id FROM program p WHERE p.org_id = NEW.org_id ORDER BY p.id ASC FOR UPDATE;
    SELECT p.id, p.review_window_active INTO v_program_id, v_active
    FROM program_role_grant g
    JOIN program p ON p.org_id = g.org_id AND p.id = g.program_id
    WHERE g.org_id = NEW.org_id AND g.user_id = NEW.user_id
      AND ((v_new_reviewer AND (g.role = 'outreach' OR g.can_export_contacts))
        OR (v_new_contact AND g.role = 'reviewer'))
    ORDER BY p.review_window_active DESC
    LIMIT 1;
  ELSE
    PERFORM 1 FROM program p WHERE p.org_id = NEW.org_id AND p.id = NEW.program_id FOR UPDATE;
    SELECT p.id, p.review_window_active INTO v_program_id, v_active
    FROM membership m
    JOIN program p ON p.org_id = m.org_id AND p.id = NEW.program_id
    WHERE m.org_id = NEW.org_id AND m.user_id = NEW.user_id
      AND ((v_new_reviewer AND (m.role = 'outreach' OR m.can_export_contacts))
        OR (v_new_contact AND m.role = 'reviewer'));
  END IF;

  IF v_program_id IS NOT NULL THEN
    IF v_active THEN
      RAISE EXCEPTION 'reviewer and outreach access cannot be combined while the review window is open'
        USING ERRCODE = '23514', CONSTRAINT = 'enforce_review_window_mutex', TABLE = TG_TABLE_NAME;
    END IF;
    RAISE WARNING 'user holds both reviewer and outreach access on program %; resolve before the review window opens', v_program_id;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER enforce_review_window_mutex BEFORE INSERT OR UPDATE ON membership
  FOR EACH ROW EXECUTE FUNCTION enforce_review_window_mutex();
CREATE TRIGGER enforce_review_window_mutex BEFORE INSERT OR UPDATE ON program_role_grant
  FOR EACH ROW EXECUTE FUNCTION enforce_review_window_mutex();
CREATE TRIGGER enforce_review_window_mutex BEFORE UPDATE ON program
  FOR EACH ROW WHEN (NEW.review_window_active AND NOT OLD.review_window_active)
  EXECUTE FUNCTION enforce_review_window_mutex();

-- V3 §2.1: program.slug is a wire identifier and freezes once anything depends on it.
-- The currency guard is the other half of enforce_cost_entry_currency.
CREATE FUNCTION enforce_program_immutability() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.slug IS DISTINCT FROM OLD.slug AND (
    EXISTS (
      SELECT 1 FROM short_binding b
      JOIN placement_ref r ON r.org_id = b.org_id AND r.id = b.placement_ref_id
      WHERE r.org_id = OLD.org_id AND r.program_id = OLD.id AND b.status = 'active')
    OR EXISTS (SELECT 1 FROM event e WHERE e.org_id = OLD.org_id AND e.program_id = OLD.id)
  ) THEN
    RAISE EXCEPTION 'program.slug is immutable after a link is published or an event is ingested'
      USING ERRCODE = '23514', CONSTRAINT = 'program_slug_immutable', TABLE = 'program';
  END IF;
  IF NEW.currency IS DISTINCT FROM OLD.currency
    AND EXISTS (SELECT 1 FROM cost_entry c WHERE c.org_id = OLD.org_id AND c.program_id = OLD.id) THEN
    RAISE EXCEPTION 'program.currency cannot change while cost entries exist'
      USING ERRCODE = '23514', CONSTRAINT = 'cost_entry_currency_matches_program', TABLE = 'program';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER enforce_program_immutability BEFORE UPDATE OF slug, currency ON program
  FOR EACH ROW EXECUTE FUNCTION enforce_program_immutability();

CREATE FUNCTION enforce_cost_entry_currency() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_currency char(3);
BEGIN
  SELECT p.currency INTO v_currency FROM program p
  WHERE p.org_id = NEW.org_id AND p.id = NEW.program_id FOR SHARE;
  IF NEW.currency IS DISTINCT FROM v_currency THEN
    RAISE EXCEPTION 'cost_entry.currency must equal program.currency'
      USING ERRCODE = '23514', CONSTRAINT = 'cost_entry_currency_matches_program', TABLE = 'cost_entry';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER enforce_cost_entry_currency BEFORE INSERT OR UPDATE OF currency, program_id ON cost_entry
  FOR EACH ROW EXECUTE FUNCTION enforce_cost_entry_currency();

CREATE FUNCTION enforce_placement_tag_dimensions() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM program_tag t
    WHERE t.org_id = NEW.org_id
      AND ((t.id = NEW.angle_tag_id AND t.dimension <> 'angle')
        OR (t.id = NEW.format_tag_id AND t.dimension <> 'format'))
  ) THEN
    RAISE EXCEPTION 'angle_tag_id and format_tag_id must reference tags of the matching dimension'
      USING ERRCODE = '23514', CONSTRAINT = 'placement_ref_tag_dimension', TABLE = 'placement_ref';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER enforce_placement_tag_dimensions BEFORE INSERT OR UPDATE OF angle_tag_id, format_tag_id ON placement_ref
  FOR EACH ROW WHEN (NEW.angle_tag_id IS NOT NULL OR NEW.format_tag_id IS NOT NULL)
  EXECUTE FUNCTION enforce_placement_tag_dimensions();

-- Rules a CHECK cannot express because they need the host, organization or placement row (V3 §2.1).
-- A foreign key bypasses RLS, so host visibility is verified here: a tenant can bind only to a shared
-- host or its own, and gets the same error whether another tenant's host exists or not.
CREATE FUNCTION enforce_short_binding_rules() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_shared boolean;
  v_org_slug text;
  v_ref_code text;
BEGIN
  SELECT h.is_shared INTO v_shared FROM host h
  WHERE h.id = NEW.host_id AND (h.org_id IS NULL OR h.org_id = NEW.org_id);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'host is not available'
      USING ERRCODE = '23514', CONSTRAINT = 'short_binding_host_available', TABLE = 'short_binding';
  END IF;

  IF NEW.code_kind = 'canonical' THEN
    SELECT r.ref_code INTO v_ref_code FROM placement_ref r
    WHERE r.org_id = NEW.org_id AND r.id = NEW.placement_ref_id;
    IF v_ref_code IS DISTINCT FROM NEW.code THEN
      RAISE EXCEPTION 'a canonical code must equal its placement ref_code'
        USING ERRCODE = '23514', CONSTRAINT = 'short_binding_canonical_matches_ref', TABLE = 'short_binding';
    END IF;
  ELSIF v_shared THEN
    SELECT o.slug INTO v_org_slug FROM organization o WHERE o.id = NEW.org_id;
    IF v_org_slug IS NULL OR NOT starts_with(NEW.code, v_org_slug || '/') THEN
      RAISE EXCEPTION 'an alias on a shared host must start with the organization slug'
        USING ERRCODE = '23514', CONSTRAINT = 'short_binding_shared_alias_prefix', TABLE = 'short_binding';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER enforce_short_binding_rules
  BEFORE INSERT OR UPDATE OF host_id, code, code_kind, org_id, placement_ref_id ON short_binding
  FOR EACH ROW EXECUTE FUNCTION enforce_short_binding_rules();

-- V3 §2.1: published_form must match reality at commit. Deferred so a publish transaction can write
-- the placement and its binding in any order. Also fires when a binding is retired, moved or deleted.
CREATE FUNCTION enforce_published_form() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_org_id uuid;
  v_placement_id uuid;
  v_form text;
  v_program_id uuid;
  v_prior_org text := current_setting('app.org_id', true);
  v_wrapped_ok boolean := true;
  v_direct_ok boolean := true;
BEGIN
  IF TG_TABLE_NAME = 'placement_ref' THEN
    v_org_id := NEW.org_id;
    v_placement_id := NEW.id;
  ELSE
    v_org_id := OLD.org_id;
    v_placement_id := OLD.placement_ref_id;
  END IF;

  -- This runs at commit, when a multi-tenant migration may already have moved app.org_id on. Without
  -- restoring the row's own context RLS would hide it and the check would pass without checking.
  PERFORM set_config('app.org_id', v_org_id::text, true);

  SELECT r.published_form, r.program_id INTO v_form, v_program_id
  FROM placement_ref r
  WHERE r.org_id = v_org_id AND r.id = v_placement_id AND r.status = 'active';

  IF v_form IN ('wrapped', 'both') THEN
    v_wrapped_ok := EXISTS (
      SELECT 1 FROM short_binding b
      WHERE b.org_id = v_org_id AND b.placement_ref_id = v_placement_id AND b.status = 'active');
  END IF;
  IF v_form IN ('direct', 'both') THEN
    v_direct_ok := EXISTS (
      SELECT 1 FROM connection c
      WHERE c.org_id = v_org_id AND c.program_id = v_program_id AND c.status = 'active'
        AND (c.capability_manifest_json ->> 'supports_arrival_logging')::boolean = true);
  END IF;

  PERFORM set_config('app.org_id', coalesce(v_prior_org, ''), true);

  IF NOT v_wrapped_ok THEN
    RAISE EXCEPTION 'published_form % requires an active short binding', v_form
      USING ERRCODE = '23514', CONSTRAINT = 'placement_ref_published_form', TABLE = 'placement_ref';
  END IF;
  IF NOT v_direct_ok THEN
    RAISE EXCEPTION 'published_form % requires an active connection that logs arrivals', v_form
      USING ERRCODE = '23514', CONSTRAINT = 'placement_ref_published_form', TABLE = 'placement_ref';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER enforce_published_form
  AFTER INSERT OR UPDATE OF published_form, status, program_id ON placement_ref
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION enforce_published_form();
CREATE CONSTRAINT TRIGGER enforce_published_form
  AFTER DELETE OR UPDATE OF status, placement_ref_id ON short_binding
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION enforce_published_form();

-- ---------------------------------------------------------------------------------------------
-- 14. Row level security: ENABLE + FORCE on every tenant table and every partition
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  c_tenant constant text := 'org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid';
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
      AND c.relname NOT IN ('schema_migrations', 'r2_replay_object', 'edge_unknown_ref_daily')
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    IF t NOT IN ('organization', 'host') THEN
      EXECUTE format('CREATE POLICY tenant_isolation ON public.%I FOR ALL USING (%s) WITH CHECK (%s)', t, c_tenant, c_tenant);
    END IF;
  END LOOP;
END
$$;

CREATE POLICY tenant_isolation ON organization FOR ALL
  USING (id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Tenants can read shared platform hosts but can write only their own.
CREATE POLICY host_tenant_select ON host FOR SELECT
  USING (org_id IS NULL OR org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
CREATE POLICY host_tenant_insert ON host FOR INSERT
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
CREATE POLICY host_tenant_update ON host FOR UPDATE
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
CREATE POLICY host_tenant_delete ON host FOR DELETE
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
CREATE POLICY host_shared_migrator ON host FOR ALL TO migrator
  USING (org_id IS NULL) WITH CHECK (org_id IS NULL);

-- migrator may drain the default partitions into newly created months without holding BYPASSRLS.
CREATE POLICY default_drain_migrator_select ON event_default FOR SELECT TO migrator USING (true);
CREATE POLICY default_drain_migrator_delete ON event_default FOR DELETE TO migrator USING (true);
CREATE POLICY default_drain_migrator_select ON event_dedupe_default FOR SELECT TO migrator USING (true);
CREATE POLICY default_drain_migrator_delete ON event_dedupe_default FOR DELETE TO migrator USING (true);

-- ---------------------------------------------------------------------------------------------
-- 15. Table privileges
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  -- Monthly partitions get no direct grant at all: applications go through the parent table.
  FOR t IN
    SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
      AND c.relname NOT IN ('schema_migrations', 'r2_replay_object', 'edge_unknown_ref_daily')
  LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO app_web, app_worker', t);
  END LOOP;
END
$$;
GRANT SELECT ON event_default, event_dedupe_default TO app_web, app_worker;

-- Append-only history.
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM app_web, app_worker;
REVOKE UPDATE, DELETE, TRUNCATE ON link_version FROM app_web, app_worker;
GRANT UPDATE (effective_to) ON link_version TO app_web, app_worker;

REVOKE ALL ON r2_replay_object, edge_unknown_ref_daily FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON r2_replay_object TO app_worker;
GRANT SELECT, INSERT, UPDATE ON edge_unknown_ref_daily TO app_web;
GRANT SELECT, DELETE ON edge_unknown_ref_daily TO app_worker;

-- ---------------------------------------------------------------------------------------------
-- 16. The seven waggle_resolver functions
--     The only places that read across tenants. Each returns the minimum the caller needs before a
--     tenant context exists. Suspended organizations never resolve, so ingress fails closed.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION resolve_short_binding(p_host_id uuid, p_code text)
RETURNS TABLE (
  org_id uuid, program_id uuid, placement_ref_id uuid, short_binding_id uuid, status text,
  schedule_json jsonb, ref_code text, is_nurture boolean, version int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT b.org_id, r.program_id, r.id, b.id, b.status, b.schedule_json, r.ref_code::text, r.is_nurture, b.version
  FROM public.short_binding b
  JOIN public.placement_ref r ON r.org_id = b.org_id AND r.id = b.placement_ref_id
  JOIN public.organization o ON o.id = b.org_id AND o.status = 'active'
  WHERE b.host_id = p_host_id AND b.code = p_code
$$;

CREATE FUNCTION resolve_api_key(p_key_prefix text, p_key_hash text)
RETURNS TABLE (
  org_id uuid, api_key_id uuid, key_hash text, scope text, program_id uuid, connector_id uuid,
  signing_secret_enc bytea, expires_at timestamptz, revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT k.org_id, k.id, k.key_hash, k.scope, k.program_id, k.connector_id, k.signing_secret_enc, k.expires_at, k.revoked_at
  FROM public.api_key k
  JOIN public.organization o ON o.id = k.org_id AND o.status = 'active'
  WHERE k.key_prefix = p_key_prefix AND k.key_hash = p_key_hash
$$;

CREATE FUNCTION list_active_org_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT o.id FROM public.organization o WHERE o.status = 'active' ORDER BY o.id
$$;

CREATE FUNCTION list_user_memberships(p_user_id uuid)
RETURNS TABLE (org_id uuid, org_slug text, role text, can_export_contacts boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT m.org_id, o.slug, m.role, m.can_export_contacts
  FROM public.membership m
  JOIN public.organization o ON o.id = m.org_id AND o.status = 'active'
  WHERE m.user_id = p_user_id
  ORDER BY o.slug
$$;

CREATE FUNCTION resolve_connection_for_webhook(p_connection_id uuid)
RETURNS TABLE (org_id uuid, program_id uuid, connector_type text, status text, config_json jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.org_id, c.program_id, c.connector_type, c.status, c.config_json
  FROM public.connection c
  JOIN public.organization o ON o.id = c.org_id AND o.status = 'active'
  WHERE c.id = p_connection_id
$$;

CREATE FUNCTION list_edge_host_bindings(p_hostname text)
RETURNS TABLE (host_id uuid, org_id uuid, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT h.id, h.org_id, h.status FROM public.host h WHERE h.hostname = lower(p_hostname)
$$;

CREATE FUNCTION count_default_partition_rows()
RETURNS TABLE (event_default_count bigint, event_dedupe_default_count bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT (SELECT count(*) FROM public.event_default), (SELECT count(*) FROM public.event_dedupe_default)
$$;

GRANT SELECT ON organization, short_binding, api_key, membership, connection, host, placement_ref,
  event_default, event_dedupe_default TO waggle_resolver;

-- Privileges are settled before the ownership transfer, after which migrator can no longer change them.
REVOKE ALL ON FUNCTION
  resolve_short_binding(uuid, text), resolve_api_key(text, text), list_active_org_ids(),
  list_user_memberships(uuid), resolve_connection_for_webhook(uuid), list_edge_host_bindings(text),
  count_default_partition_rows() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  resolve_short_binding(uuid, text), resolve_api_key(text, text), list_user_memberships(uuid),
  resolve_connection_for_webhook(uuid), list_edge_host_bindings(text) TO app_web;
GRANT EXECUTE ON FUNCTION list_active_org_ids(), count_default_partition_rows() TO app_worker;

-- PG 16 requires the new owner to hold CREATE on the schema; it does so only for these statements.
GRANT USAGE, CREATE ON SCHEMA public TO waggle_resolver;
ALTER FUNCTION resolve_short_binding(uuid, text) OWNER TO waggle_resolver;
ALTER FUNCTION resolve_api_key(text, text) OWNER TO waggle_resolver;
ALTER FUNCTION list_active_org_ids() OWNER TO waggle_resolver;
ALTER FUNCTION list_user_memberships(uuid) OWNER TO waggle_resolver;
ALTER FUNCTION resolve_connection_for_webhook(uuid) OWNER TO waggle_resolver;
ALTER FUNCTION list_edge_host_bindings(text) OWNER TO waggle_resolver;
ALTER FUNCTION count_default_partition_rows() OWNER TO waggle_resolver;
REVOKE CREATE ON SCHEMA public FROM waggle_resolver;

-- ---------------------------------------------------------------------------------------------
-- 17. Worker enqueue wrapper: app_web's only route into graphile_worker
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION enqueue_worker_job(
  p_task text, p_payload jsonb, p_run_at timestamptz DEFAULT now(),
  p_job_key text DEFAULT NULL, p_job_key_mode text DEFAULT 'replace')
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, graphile_worker, pg_temp AS $$
DECLARE
  v_context_org uuid := NULLIF(current_setting('app.org_id', true), '')::uuid;
  v_payload_org uuid;
BEGIN
  IF p_task IS NULL OR p_task NOT IN (
    'erasure.process', 'connector.test_connection', 'connector.sync', 'attribution.rerun', 'cycle.seal') THEN
    RAISE EXCEPTION 'task is not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_job_key_mode IS NULL OR p_job_key_mode NOT IN ('replace', 'preserve_run_at', 'unsafe_dedupe') THEN
    RAISE EXCEPTION 'invalid job_key_mode' USING ERRCODE = '22023';
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'payload must be a JSON object' USING ERRCODE = '42501';
  END IF;
  -- NULL-safe throughout: a missing tenant context and a missing payload org_id must not "match".
  -- The cast sits behind its own IF because SQL does not guarantee evaluation order within OR.
  IF jsonb_typeof(p_payload -> 'org_id') = 'string' AND pg_input_is_valid(p_payload ->> 'org_id', 'uuid') THEN
    v_payload_org := (p_payload ->> 'org_id')::uuid;
  END IF;
  IF v_context_org IS NULL OR v_payload_org IS NULL OR v_payload_org <> v_context_org THEN
    RAISE EXCEPTION 'payload org_id must match the tenant context' USING ERRCODE = '42501';
  END IF;

  RETURN (graphile_worker.add_job(
    identifier := p_task,
    payload := p_payload::json,
    run_at := coalesce(p_run_at, now()),
    job_key := p_job_key,
    job_key_mode := p_job_key_mode)).id;
END
$$;
REVOKE ALL ON FUNCTION enqueue_worker_job(text, jsonb, timestamptz, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION enqueue_worker_job(text, jsonb, timestamptz, text, text) TO app_web;

REVOKE ALL ON FUNCTION
  enforce_review_window_mutex(), enforce_program_immutability(), enforce_cost_entry_currency(),
  enforce_placement_tag_dimensions(), enforce_short_binding_rules(), enforce_published_form() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 18. Postconditions: refuse to commit a baseline that is weaker than V3 requires
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
  v_bad text;
  v_count int;
BEGIN
  SELECT string_agg(c.relname, ', ') INTO v_bad FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
    AND c.relname NOT IN ('schema_migrations', 'r2_replay_object', 'edge_unknown_ref_daily')
    AND NOT (c.relrowsecurity AND c.relforcerowsecurity
      AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'tables without forced row level security: %', v_bad;
  END IF;

  SELECT count(*) INTO v_count FROM pg_inherits
  WHERE inhparent IN ('public.event'::regclass, 'public.event_dedupe'::regclass);
  IF v_count <> 50 THEN
    RAISE EXCEPTION 'expected 2 x (24 months + default) partitions, found %', v_count;
  END IF;

  SELECT count(*) INTO v_count FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND p.proowner = 'waggle_resolver'::regrole AND p.prosecdef;
  IF v_count <> 7 THEN
    RAISE EXCEPTION 'waggle_resolver must own exactly 7 SECURITY DEFINER functions, found %', v_count;
  END IF;
  IF has_schema_privilege('waggle_resolver', 'public', 'CREATE') THEN
    RAISE EXCEPTION 'waggle_resolver must not keep CREATE on schema public';
  END IF;
  IF has_schema_privilege('app_web', 'graphile_worker', 'USAGE') THEN
    RAISE EXCEPTION 'app_web must not have access to schema graphile_worker';
  END IF;
END
$$;
