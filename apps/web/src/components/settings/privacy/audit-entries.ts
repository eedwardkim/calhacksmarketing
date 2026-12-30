import type { AuditEntry } from '@waggle/contracts/dtos';
import type { AuditAction } from '@waggle/contracts/enums';

export const AUDIT_ACTION_LABELS: Readonly<Record<AuditAction, string>> = {
  'incomplete.export': 'Contact data exported',
  'incomplete.reminder': 'Reminders requested',
  'incomplete.access_denied': 'Contact data refused',
  'secret.rotated': 'Secret stored',
  'privacy_mode.changed': 'Privacy mode changed',
  'review_window.changed': 'Review window changed',
  'role.changed': 'Role changed',
  'role.denied': 'Access refused',
  'erasure.requested': 'Erasure requested',
  'link.retired': 'Link retired',
  'program.state_changed': 'Program state changed',
  'cost.superseded': 'Cost superseded',
  'cycle.sealed': 'Cycle sealed',
  'connection.changed': 'Connection changed',
  'connection.deleted': 'Connection deleted',
  'api_key.created': 'API key created',
  'api_key.revoked': 'API key revoked',
};

export function actorOf({ actor_type, actor_user_id, actor_api_key_id }: Pick<AuditEntry, 'actor_type' | 'actor_user_id' | 'actor_api_key_id'>): string {
  switch (actor_type) {
    case 'user': return `User ${actor_user_id ?? 'unknown'}`;
    case 'api_key': return `API key ${actor_api_key_id ?? 'unknown'}`;
    case 'system': return 'System';
  }
}

/** Names and values as they were logged. Nested values stay JSON. */
export const detailsOf = ({ reason, metadata }: Pick<AuditEntry, 'reason' | 'metadata'>): string =>
  [...(reason === null ? [] : [['reason', reason] as const]), ...Object.entries(metadata)]
    .map(([name, value]) => `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join(', ');
