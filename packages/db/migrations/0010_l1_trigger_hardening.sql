-- 0010_l1_trigger_hardening.sql: review-window mutex race and malformed manifests
-- (docs/canonical-spec.md V3 §5.2, §2.1).
--
-- Runs as `migrator`, in one transaction. Replacing a function keeps its owner and its privileges, so
-- the REVOKE ... FROM PUBLIC of 0001 still holds.

-- ---------------------------------------------------------------------------------------------
-- 1. Review-window mutex: one advisory lock per organization
--    0001 locked the program rows it could see. Under READ COMMITTED a program inserted by a concurrent
--    transaction is invisible, so nothing was locked and a conflicting grant could slip through.
--
--    The advisory lock covers rows that do not exist yet. It serializes all three branches, so the
--    former SELECT ... FOR UPDATE on program is gone: taken underneath the advisory lock it would
--    order the two locks differently from an UPDATE of program and deadlock (40P01). This supersedes
--    the FOR UPDATE detail of §5.2; the truth table is unchanged.
--
--    Every check must see what the previous lock holder committed. Only READ COMMITTED takes a new
--    snapshot per statement, so any other isolation level is refused instead of judged on stale rows.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_review_window_mutex() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_program_id uuid;
  v_active boolean;
  v_new_reviewer boolean;
  v_new_contact boolean;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'role and review window changes require READ COMMITTED'
      USING ERRCODE = '23514', CONSTRAINT = 'enforce_review_window_mutex_isolation', TABLE = TG_TABLE_NAME;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('review_window_mutex:' || NEW.org_id::text, 0));

  IF TG_TABLE_NAME = 'program' THEN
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
    SELECT p.id, p.review_window_active INTO v_program_id, v_active
    FROM program_role_grant g
    JOIN program p ON p.org_id = g.org_id AND p.id = g.program_id
    WHERE g.org_id = NEW.org_id AND g.user_id = NEW.user_id
      AND ((v_new_reviewer AND (g.role = 'outreach' OR g.can_export_contacts))
        OR (v_new_contact AND g.role = 'reviewer'))
    ORDER BY p.review_window_active DESC
    LIMIT 1;
  ELSE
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

-- AFTER, not BEFORE: the row lock of the UPDATE is then always taken ahead of the advisory lock.
DROP TRIGGER enforce_review_window_mutex ON public.program;
CREATE TRIGGER enforce_review_window_mutex AFTER UPDATE ON public.program
  FOR EACH ROW WHEN (NEW.review_window_active AND NOT OLD.review_window_active)
  EXECUTE FUNCTION public.enforce_review_window_mutex();

-- ---------------------------------------------------------------------------------------------
-- 2. published_form: compare the capability as jsonb
--    The former cast to boolean raised 22P02 on a value such as "maybe". Anything but the JSON literal
--    true now simply does not satisfy the rule. The rest of the function is unchanged.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_published_form() RETURNS trigger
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
        AND (c.capability_manifest_json -> 'supports_arrival_logging') = 'true'::jsonb);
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
