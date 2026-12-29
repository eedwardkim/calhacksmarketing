-- 0002_b0_hardening.sql: integrity and isolation follow-ups to 0001 (docs/canonical-spec.md V3 §5.1, §5.3).
--
-- Runs as `migrator`, in one transaction. The CHECK constraints are validated against the existing rows
-- of every tenant, so a violation stops the migration. The new triggers judge later writes only.

-- ---------------------------------------------------------------------------------------------
-- 1. Worker enqueue wrapper: tenant-prefixed job keys
--    graphile-worker job keys are unique across the whole cluster of tenants. Without this check a
--    caller that skips the TypeScript helper could replace another tenant's pending job.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enqueue_worker_job(
  p_task text, p_payload jsonb, p_run_at timestamptz DEFAULT now(),
  p_job_key text DEFAULT NULL, p_job_key_mode text DEFAULT 'replace')
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, graphile_worker, pg_temp AS $$
DECLARE
  v_context_org_text text := current_setting('app.org_id', true);
  v_context_org uuid;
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
  -- Each cast sits behind its own IF because SQL does not guarantee evaluation order within AND or OR.
  IF pg_input_is_valid(v_context_org_text, 'uuid') THEN
    v_context_org := v_context_org_text::uuid;
  END IF;
  IF jsonb_typeof(p_payload -> 'org_id') = 'string' AND pg_input_is_valid(p_payload ->> 'org_id', 'uuid') THEN
    v_payload_org := (p_payload ->> 'org_id')::uuid;
  END IF;
  IF v_context_org IS NULL OR v_payload_org IS NULL OR v_payload_org <> v_context_org THEN
    RAISE EXCEPTION 'payload org_id must match the tenant context' USING ERRCODE = '42501';
  END IF;

  IF p_job_key IS NOT NULL THEN
    IF NOT starts_with(p_job_key, v_context_org::text || ':') THEN
      RAISE EXCEPTION 'job_key must start with the tenant org_id' USING ERRCODE = '42501';
    END IF;
    -- 36 characters of uuid and the colon; btrim() alone would strip spaces only.
    IF length(p_job_key) > 512 OR btrim(substr(p_job_key, 38), E' \t\n\r\f\x0B') = '' THEN
      RAISE EXCEPTION 'job_key needs a non-blank suffix and at most 512 characters' USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN (graphile_worker.add_job(
    identifier := p_task,
    payload := p_payload::json,
    run_at := coalesce(p_run_at, now()),
    job_key := p_job_key,
    job_key_mode := p_job_key_mode)).id;
END
$$;
REVOKE ALL ON FUNCTION public.enqueue_worker_job(text, jsonb, timestamptz, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.enqueue_worker_job(text, jsonb, timestamptz, text, text) TO app_web;

-- ---------------------------------------------------------------------------------------------
-- 2. organization.default_host_id: a shared host or the organization's own
--    A foreign key bypasses RLS, so ownership is verified here. Deferred like the foreign key itself:
--    an organization is inserted before its dedicated host.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION public.enforce_org_default_host() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_prior_org text := current_setting('app.org_id', true);
  v_host_id uuid;
  v_available boolean := true;
BEGIN
  -- At commit app.org_id may already belong to another tenant; see enforce_published_form() in 0001.
  PERFORM set_config('app.org_id', NEW.id::text, true);

  -- Judge the committed value, not NEW: a later statement may have corrected or deleted the row.
  SELECT o.default_host_id INTO v_host_id FROM public.organization o WHERE o.id = NEW.id;
  IF v_host_id IS NOT NULL THEN
    v_available := EXISTS (
      SELECT 1 FROM public.host h WHERE h.id = v_host_id AND (h.org_id IS NULL OR h.org_id = NEW.id));
  END IF;

  PERFORM set_config('app.org_id', coalesce(v_prior_org, ''), true);

  IF NOT v_available THEN
    RAISE EXCEPTION 'default host is not available'
      USING ERRCODE = '23514', CONSTRAINT = 'organization_default_host_available', TABLE = 'organization';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER enforce_org_default_host
  AFTER INSERT OR UPDATE OF default_host_id ON public.organization
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.enforce_org_default_host();

-- ---------------------------------------------------------------------------------------------
-- 3. published_form, seen from the connection (V3 §2.1)
--    0001 checks when a placement or binding changes. Losing the program's last arrival-logging
--    connection breaks the same promise for every active direct or both placement.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION public.enforce_published_form_connection() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_prior_org text := current_setting('app.org_id', true);
  v_broken_form text;
BEGIN
  -- A connection that satisfied no placement cannot break one. Without this, a program that is already
  -- broken would refuse every edit of its other connections, such as recording a failed sync.
  IF OLD.program_id IS NULL OR OLD.status <> 'active'
     OR coalesce(OLD.capability_manifest_json ->> 'supports_arrival_logging', 'false') = 'false' THEN
    RETURN NULL;
  END IF;

  PERFORM set_config('app.org_id', OLD.org_id::text, true);

  -- Compared as jsonb: a cast to boolean could run before the other conditions and fail with 22P02.
  SELECT r.published_form INTO v_broken_form
  FROM public.placement_ref r
  WHERE r.org_id = OLD.org_id AND r.program_id = OLD.program_id
    AND r.status = 'active' AND r.published_form IN ('direct', 'both')
    AND NOT EXISTS (
      SELECT 1 FROM public.connection c
      WHERE c.org_id = OLD.org_id AND c.program_id = OLD.program_id AND c.status = 'active'
        AND (c.capability_manifest_json -> 'supports_arrival_logging') = 'true'::jsonb)
  LIMIT 1;

  PERFORM set_config('app.org_id', coalesce(v_prior_org, ''), true);

  IF v_broken_form IS NOT NULL THEN
    RAISE EXCEPTION 'published_form % requires an active connection that logs arrivals', v_broken_form
      USING ERRCODE = '23514', CONSTRAINT = 'placement_ref_published_form', TABLE = 'connection';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER enforce_published_form_on_connection
  AFTER DELETE OR UPDATE OF status, capability_manifest_json, program_id, org_id ON public.connection
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.enforce_published_form_connection();

REVOKE ALL ON FUNCTION public.enforce_org_default_host(), public.enforce_published_form_connection() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 4. Tighter CHECK constraints
-- ---------------------------------------------------------------------------------------------

-- normalizeBindingCode() reads i and l as 1 and o as 0, so an alias must not fold into a canonical code
-- either: it could never be looked up as an alias and might shadow another placement.
ALTER TABLE public.short_binding
  DROP CONSTRAINT short_binding_code_format,
  ADD CONSTRAINT short_binding_code_format CHECK (
    (code_kind = 'canonical' AND code ~ '^[0-9A-HJKMNP-TV-Z]{7}$')
    OR (code_kind = 'alias' AND length(code) <= 128
        AND code ~ '^([a-z0-9-]+/)?[a-z0-9][a-z0-9_.-]*$'
        AND upper(translate(code, 'ilo', '110')) !~ '^[0-9A-HJKMNP-TV-Z]{7}$'));

-- A carry is a return visit seen by the origin or by a duplicate bind, never by the edge (V3 §3.4).
ALTER TABLE public.rollup_daily
  DROP CONSTRAINT rollup_daily_click_origin_split,
  ADD CONSTRAINT rollup_daily_click_origin_split CHECK (
    (edge_clicks = 0 OR click_origin = 'edge_redirect')
    AND (origin_arrivals = 0 OR click_origin = 'origin_arrival')
    AND (carry_hits = 0 OR click_origin IN ('origin_arrival', 'none')));

-- ---------------------------------------------------------------------------------------------
-- 5. waggle_resolver functions: the eighth resolver, and suspended organizations at the edge
--    waggle_resolver needs CREATE on the schema to own or replace a function; it holds it only here.
-- ---------------------------------------------------------------------------------------------
GRANT USAGE, CREATE ON SCHEMA public TO waggle_resolver;

-- Statutory erasure replay and retention purge only. A suspended organization still owes both, which is
-- why this one includes it; everything else iterates list_active_org_ids().
CREATE FUNCTION public.list_compliance_org_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT o.id FROM public.organization o ORDER BY o.id
$$;
REVOKE ALL ON FUNCTION public.list_compliance_org_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_compliance_org_ids() TO app_worker;
ALTER FUNCTION public.list_compliance_org_ids() OWNER TO waggle_resolver;

-- Only the owner may replace a function, and migrator can become the owner but does not inherit from it.
-- Replacing keeps the owner and the privileges set in 0001.
SET LOCAL ROLE waggle_resolver;
CREATE OR REPLACE FUNCTION public.list_edge_host_bindings(p_hostname text)
RETURNS TABLE (host_id uuid, org_id uuid, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT h.id, h.org_id, h.status
  FROM public.host h
  LEFT JOIN public.organization o ON o.id = h.org_id
  WHERE h.hostname = lower(p_hostname) AND (h.org_id IS NULL OR o.status = 'active')
$$;
RESET ROLE;

REVOKE CREATE ON SCHEMA public FROM waggle_resolver;

-- ---------------------------------------------------------------------------------------------
-- 6. Postconditions
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
  v_count int;
BEGIN
  IF current_user <> 'migrator' THEN
    RAISE EXCEPTION 'migration must finish as migrator, not %', current_user;
  END IF;
  SELECT count(*) INTO v_count FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND p.proowner = 'waggle_resolver'::regrole AND p.prosecdef;
  IF v_count <> 8 THEN
    RAISE EXCEPTION 'waggle_resolver must own exactly 8 SECURITY DEFINER functions, found %', v_count;
  END IF;
  IF has_schema_privilege('waggle_resolver', 'public', 'CREATE') THEN
    RAISE EXCEPTION 'waggle_resolver must not keep CREATE on schema public';
  END IF;
END
$$;
