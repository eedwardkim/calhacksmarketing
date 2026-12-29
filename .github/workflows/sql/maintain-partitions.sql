-- Monthly upkeep of the event and event_dedupe partitions (V3 §5.4). Runs as migrator in one psql
-- session, through ../scripts/maintain-partitions.sh, with -v drain=true|false.
--
-- That script publishes the INFO and ERROR lines raised here in a public log, so they carry partition
-- names, sizes and counts only. There is no date override on purpose: a settable clock could expire
-- every partition.
\set ON_ERROR_STOP on
\set VERBOSITY terse

SET search_path = public, pg_temp;
SET TIME ZONE 'UTC';
SET datestyle = 'ISO, YMD';
SET client_min_messages = 'warning';
SET statement_timeout = '10min';
SET waggle.drain = :'drain';

DO $$
BEGIN
  IF session_user <> 'migrator' OR current_user <> 'migrator' THEN
    RAISE EXCEPTION 'refused: partition maintenance runs only as migrator';
  END IF;
  -- Without these policies migrator would count zero rows in a default partition that is not empty.
  IF (SELECT count(*) FROM pg_policy
      WHERE polrelid IN ('public.event_default'::regclass, 'public.event_dedupe_default'::regclass)
        AND polname IN ('default_drain_migrator_select', 'default_drain_migrator_delete')) <> 4 THEN
    RAISE EXCEPTION 'refused: the drain policies on the default partitions are missing';
  END IF;
END
$$;

-- The key db:migrate holds (packages/db/src/migrator.ts). Waiting here blocks nobody, unlike waiting for
-- a table lock, behind which every other query on event queues up.
SET lock_timeout = '5min';
DO $$ BEGIN PERFORM pg_advisory_lock(7201126001); END $$;
SET lock_timeout = '5s';

CREATE TEMP VIEW partitions AS
SELECT p.relname::text AS parent, c.oid, c.relname::text AS name, b.bound = 'DEFAULT' AS is_default,
  r.lower_bound, r.upper_bound,
  c.relname = p.relname || to_char(r.lower_bound, '_YYYY_MM')
    AND r.upper_bound = r.lower_bound + interval '1 month' AS is_month
FROM pg_inherits i
JOIN pg_class c ON c.oid = i.inhrelid
JOIN pg_class p ON p.oid = i.inhparent
CROSS JOIN LATERAL pg_get_expr(c.relpartbound, c.oid) AS b (bound)
CROSS JOIN LATERAL (SELECT
  substring(b.bound FROM $re$FROM \('([^']+)'\)$re$)::timestamptz,
  substring(b.bound FROM $re$TO \('([^']+)'\)$re$)::timestamptz) AS r (lower_bound, upper_bound)
WHERE i.inhparent IN ('public.event'::regclass, 'public.event_dedupe'::regclass);

-- Same name, bounds and policy as 0001_b0_core.sql. Applications go through the parent: no grants.
CREATE FUNCTION pg_temp.add_month(p_parent text, p_month date) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  c_tenant constant text := 'org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid';
  v_name text := p_parent || to_char(p_month, '_YYYY_MM');
  v_midnight text := CASE p_parent WHEN 'event' THEN ' 00:00:00+00' ELSE '' END;
BEGIN
  EXECUTE format('CREATE TABLE public.%I PARTITION OF public.%I FOR VALUES FROM (%L) TO (%L)', v_name, p_parent,
    to_char(p_month, 'YYYY-MM-DD') || v_midnight,
    to_char(p_month + interval '1 month', 'YYYY-MM-DD') || v_midnight);
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_name);
  EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', v_name);
  EXECUTE format('CREATE POLICY tenant_isolation ON public.%I FOR ALL USING (%s) WITH CHECK (%s)', v_name, c_tenant, c_tenant);
  RETURN v_name;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. Drain, on request: one transaction for both parents. PostgreSQL refuses to create a partition
--    while the default one holds rows for it, so the rows have to leave first.
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
  v_parent text;
  v_key text;
  v_month date;
  v_org uuid;
  v_total bigint;
  v_rows bigint;
  v_moved bigint;
  v_left bigint;
  v_names text[];
  v_notes text[] := '{}';
  v_note text;
BEGIN
  IF NOT current_setting('waggle.drain')::boolean THEN
    RETURN;
  END IF;
  -- Ingest claims the dedupe key before it writes the event; the same order here avoids deadlocks.
  LOCK TABLE public.event_dedupe, public.event IN ACCESS EXCLUSIVE MODE;

  FOR v_parent, v_key IN VALUES ('event_dedupe', 'bucket_month'), ('event', 'occurred_at') LOOP
    EXECUTE format('CREATE TEMP TABLE drained ON COMMIT DROP AS SELECT * FROM public.%I', v_parent || '_default');
    SELECT count(*) INTO v_total FROM pg_temp.drained;

    EXECUTE format($q$SELECT count(*) FROM pg_temp.drained
      WHERE (%1$I >= '0001-01-01' AND %1$I < '10000-01-01') IS NOT TRUE$q$, v_key) INTO v_rows;
    IF v_rows > 0 THEN
      RAISE EXCEPTION 'drain refused, nothing was moved: % rows in %_default have an infinite % or one outside the years 1 to 9999, which no month can hold',
        v_rows, v_parent, v_key;
    END IF;

    EXECUTE format('DELETE FROM public.%I', v_parent || '_default');
    v_names := '{}';
    FOR v_month IN EXECUTE format('SELECT DISTINCT date_trunc(''month'', %I)::date FROM pg_temp.drained ORDER BY 1', v_key) LOOP
      v_names := v_names || pg_temp.add_month(v_parent, v_month);
    END LOOP;

    -- FORCE RLS applies to migrator too, so each organization's rows go in under its own app.org_id.
    -- The id is taken from the rows, not from organization, where it may not exist.
    v_moved := 0;
    FOR v_org IN SELECT DISTINCT org_id FROM pg_temp.drained LOOP
      PERFORM set_config('app.org_id', v_org::text, true);
      EXECUTE format('INSERT INTO public.%I SELECT * FROM pg_temp.drained WHERE org_id = $1', v_parent) USING v_org;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      v_moved := v_moved + v_rows;
    END LOOP;

    EXECUTE format('SELECT count(*) FROM public.%I', v_parent || '_default') INTO v_left;
    IF v_moved <> v_total OR v_left <> 0 THEN
      RAISE EXCEPTION 'drain rolled back: %_default held % rows, % were moved and % are left', v_parent, v_total, v_moved, v_left;
    END IF;
    v_notes := v_notes || format('drained: %s rows from %s_default%s', v_total, v_parent,
      coalesce(' into ' || nullif(array_to_string(v_names, ', '), ''), ''));
    DROP TABLE pg_temp.drained;
  END LOOP;

  COMMIT;
  FOREACH v_note IN ARRAY v_notes LOOP
    RAISE INFO '%', v_note;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. The current month and the next 12. Each month commits on its own: short locks, and a month that
--    default rows block does not hold back the others.
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
  v_start constant timestamptz := date_trunc('month', now());
  v_parent text;
  v_month date;
  v_note text;
BEGIN
  FOREACH v_parent IN ARRAY ARRAY['event_dedupe', 'event'] LOOP
    FOR i IN 0..12 LOOP
      v_month := (v_start + make_interval(months => i))::date;
      CONTINUE WHEN EXISTS (
        SELECT 1 FROM pg_temp.partitions p WHERE p.parent = v_parent AND p.is_month AND p.lower_bound = v_month);
      BEGIN
        v_note := 'created: ' || pg_temp.add_month(v_parent, v_month);
      EXCEPTION WHEN check_violation THEN
        v_note := format('blocked: %s%s, its rows are in %1$s_default', v_parent, to_char(v_month, '_YYYY_MM'));
      END;
      COMMIT;
      RAISE INFO '%', v_note;
    END LOOP;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. Retention: EVENT_RETENTION_MONTHS = 13 whole UTC months, judged by the real upper bound.
--    event partitions are dropped, but never in a run that drained or that found default rows.
--    event_dedupe is only reported: it also depends on when each program closed, and migrator reads
--    zero rows from program and from monthly partitions.
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
  v_cutoff constant timestamptz := date_trunc('month', now()) - interval '13 months';
  v_hold boolean := current_setting('waggle.drain')::boolean
    OR EXISTS (SELECT 1 FROM public.event_default) OR EXISTS (SELECT 1 FROM public.event_dedupe_default);
  v_part record;
  v_dedupe text;
BEGIN
  FOR v_part IN
    SELECT name, pg_size_pretty(pg_total_relation_size(oid)) AS size
    FROM pg_temp.partitions WHERE parent = 'event' AND is_month AND upper_bound <= v_cutoff ORDER BY name
  LOOP
    IF v_hold THEN
      RAISE INFO 'kept: % (%) is past 13 months; a run without drain drops it once the default partitions are empty',
        v_part.name, v_part.size;
    ELSE
      EXECUTE format('DROP TABLE public.%I', v_part.name);
      COMMIT;
      RAISE INFO 'dropped: % (%)', v_part.name, v_part.size;
    END IF;
  END LOOP;

  SELECT string_agg(format('%s (%s)', name, pg_size_pretty(pg_total_relation_size(oid))), ', ' ORDER BY name) INTO v_dedupe
  FROM pg_temp.partitions WHERE parent = 'event_dedupe' AND is_month AND upper_bound <= v_cutoff;
  IF v_dedupe IS NOT NULL THEN
    RAISE INFO 'needs confirmation: %, past 13 months; this job never drops event_dedupe, a person decides by docs/canonical-spec.md section 5.4', v_dedupe;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Final state of both parents and every partition
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
  c_tenant constant text := '(org_id = (NULLIF(current_setting(''app.org_id''::text, true), ''''::text))::uuid)';
  v_event bigint := (SELECT count(*) FROM public.event_default);
  v_dedupe bigint := (SELECT count(*) FROM public.event_dedupe_default);
  v_problems text;
BEGIN
  WITH tree AS (
    SELECT c.oid, c.relname, c.relrowsecurity AND c.relforcerowsecurity AS forced
    FROM unnest(ARRAY['public.event', 'public.event_dedupe']::regclass[]) AS root,
      pg_partition_tree(root) AS t JOIN pg_class c ON c.oid = t.relid
  ), problem (message) AS (
    SELECT format('event_default holds %s rows and event_dedupe_default %s, drain them as described in docs/deploy/partition-maintenance.md', v_event, v_dedupe)
    WHERE v_event + v_dedupe > 0
    UNION ALL
    SELECT parent || to_char(m.month, '_YYYY_MM') || ' is missing'
    FROM unnest(ARRAY['event', 'event_dedupe']) AS parent, generate_series(0, 12) AS i,
      LATERAL (SELECT date_trunc('month', now()) + make_interval(months => i)) AS m (month)
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_temp.partitions p WHERE p.parent = parent.parent AND p.is_month AND p.lower_bound = m.month)
    UNION ALL
    SELECT name || ' has a name that does not match its bounds'
    FROM pg_temp.partitions WHERE NOT is_default AND is_month IS NOT TRUE
    UNION ALL
    SELECT relname || ' does not enable and force row level security' FROM tree WHERE NOT forced
    UNION ALL
    SELECT relname || ' lacks the expected tenant_isolation policy' FROM tree WHERE NOT EXISTS (
      SELECT 1 FROM pg_policy p
      WHERE p.polrelid = tree.oid AND p.polname = 'tenant_isolation' AND p.polcmd = '*' AND p.polpermissive
        AND p.polroles = '{0}' AND pg_get_expr(p.polqual, p.polrelid) = c_tenant
        AND pg_get_expr(p.polwithcheck, p.polrelid) = c_tenant)
    UNION ALL
    SELECT format('%s grants privileges to %s', p.name, r)
    FROM pg_temp.partitions p, unnest(ARRAY['app_web', 'app_worker']) AS r
    WHERE NOT p.is_default AND (has_table_privilege(r, p.oid, 'DELETE, TRUNCATE, TRIGGER')
      OR has_any_column_privilege(r, p.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))
  )
  SELECT string_agg(message, '; ') INTO v_problems FROM problem;

  IF v_problems IS NOT NULL THEN
    RAISE EXCEPTION '%', v_problems;
  END IF;
  RAISE INFO 'verified: % monthly partitions, the next 12 months exist, both default partitions are empty',
    (SELECT count(*) FROM pg_temp.partitions WHERE NOT is_default);
END
$$;
