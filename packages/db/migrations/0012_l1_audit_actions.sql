-- 0012_l1_audit_actions.sql: audit actions for the lifecycle of connections and API keys
-- (docs/canonical-spec.md V3 §5.3).
--
-- Runs as `migrator`, in one transaction. The new list contains the whole former one, so every existing row
-- stays valid. packages/db/src/database.ts derives AuditLogTable['action'] from this constraint: run codegen.
ALTER TABLE public.audit_log
  DROP CONSTRAINT audit_log_action_check,
  ADD CONSTRAINT audit_log_action_check CHECK (action IN (
    'incomplete.export', 'incomplete.reminder', 'incomplete.access_denied', 'secret.rotated',
    'privacy_mode.changed', 'review_window.changed', 'role.changed', 'role.denied',
    'erasure.requested', 'link.retired', 'program.state_changed', 'cost.superseded', 'cycle.sealed',
    'connection.changed', 'connection.deleted', 'api_key.created', 'api_key.revoked'));
