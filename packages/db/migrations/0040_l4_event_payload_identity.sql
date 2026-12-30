-- 0040_l4_event_payload_identity.sql: subject-derived values in event.payload_json
-- (docs/canonical-spec.md V3 §4.1, §5.4).
--
-- Runs as `migrator`, in one transaction. The new CHECK keeps every clause of 0001 and is validated against
-- the existing rows of every tenant, so a violation stops the migration. No column changes.

-- A payload outlives the subject it describes: opt-out and erasure null event.subject_id. Anything that can
-- be recomputed from a subject, such as the ledger hash or its key version, would undo that. The email clause
-- also covers "%40", because hand-built URLs carry addresses percent-encoded.
--
-- Altering the partitioned parent replaces the constraint on every partition, including event_default.
ALTER TABLE public.event
  DROP CONSTRAINT event_payload_no_raw_identity,
  ADD CONSTRAINT event_payload_no_raw_identity CHECK (
    NOT jsonb_path_exists(payload_json, '$.**.external_subject_id')
    AND NOT jsonb_path_exists(payload_json, '$.**.referrer_subject_id')
    AND NOT jsonb_path_exists(payload_json, '$.**.hmac_key_version')
    AND NOT jsonb_path_exists(payload_json, '$.**.ledger_hash')
    AND payload_json::text !~* 'el_v[0-9]+_[0-9a-f]{64}'
    AND payload_json::text !~* '[a-z0-9._%+-]+(@|%40)[a-z0-9-]+(\.[a-z0-9-]+)+');

DO $$
DECLARE
  v_missing text;
BEGIN
  SELECT string_agg(i.inhrelid::regclass::text, ', ') INTO v_missing
  FROM pg_inherits i
  WHERE i.inhparent = 'public.event'::regclass
    AND NOT EXISTS (
      SELECT 1 FROM pg_constraint c
      WHERE c.conrelid = i.inhrelid AND c.conname = 'event_payload_no_raw_identity' AND c.convalidated
        AND pg_get_constraintdef(c.oid) LIKE '%hmac_key_version%');
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'event partitions without the new payload check: %', v_missing;
  END IF;
END
$$;
