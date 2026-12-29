-- 0011_l1_org_slug_guard.sql: organization.slug freezes once an alias on a shared host carries it
-- (docs/canonical-spec.md V3 §2.1).
--
-- Such an alias is stored as '<slug>/<code>'. After a rename it would keep the old prefix, which another
-- organization could then claim. No endpoint renames an organization yet; the rule sits in the database
-- so that no future one can forget it. Retired aliases count too, because they can be reactivated.
--
-- A rename and a new alias exclude each other through one advisory lock per organization. Aliases share
-- it, a rename takes it alone, and no other tenant is ever held up. Both sides lock in the same order:
--   1. the organization row  (an UPDATE holds it before its trigger runs; the alias takes it explicitly)
--   2. the advisory lock
-- Without step 1 an alias transaction that later writes any row with a foreign key to organization, such
-- as audit_log, would wait for the row while the rename waits for the advisory lock: a deadlock (40P01).

-- ---------------------------------------------------------------------------------------------
-- 1. The rename
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION public.enforce_org_slug_immutability() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  -- The check must see what the previous lock holder committed, and only READ COMMITTED takes a new
  -- snapshot per statement. An alias needs no such guard: locking a renamed row there fails with 40001.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'changing organization.slug requires READ COMMITTED'
      USING ERRCODE = '23514', CONSTRAINT = 'organization_slug_isolation', TABLE = 'organization';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('org_slug_mutex:' || OLD.id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.short_binding b
    JOIN public.host h ON h.id = b.host_id
    WHERE b.org_id = OLD.id AND b.code_kind = 'alias' AND h.is_shared
  ) THEN
    RAISE EXCEPTION 'organization.slug is immutable while an alias on a shared host uses it'
      USING ERRCODE = '23514', CONSTRAINT = 'organization_slug_immutable', TABLE = 'organization';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER enforce_org_slug_immutability BEFORE UPDATE OF slug ON public.organization
  FOR EACH ROW WHEN (NEW.slug IS DISTINCT FROM OLD.slug)
  EXECUTE FUNCTION public.enforce_org_slug_immutability();

REVOKE ALL ON FUNCTION public.enforce_org_slug_immutability() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 2. The alias
--    Only the branch for aliases on shared hosts gains the two locks. The rest of the function is that of
--    0001; replacing it keeps its owner, its privileges and its trigger.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_short_binding_rules() RETURNS trigger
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
    PERFORM 1 FROM organization o WHERE o.id = NEW.org_id FOR KEY SHARE;
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('org_slug_mutex:' || NEW.org_id::text, 0));
    SELECT o.slug INTO v_org_slug FROM organization o WHERE o.id = NEW.org_id;
    IF v_org_slug IS NULL OR NOT starts_with(NEW.code, v_org_slug || '/') THEN
      RAISE EXCEPTION 'an alias on a shared host must start with the organization slug'
        USING ERRCODE = '23514', CONSTRAINT = 'short_binding_shared_alias_prefix', TABLE = 'short_binding';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
