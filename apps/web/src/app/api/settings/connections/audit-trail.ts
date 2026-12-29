import { isDeepStrictEqual } from 'node:util';
import { type AuditRecord, recordAudit } from '@waggle/auth';
import type { FrozenConnectorManifest } from '@waggle/connector-sdk';
import type { JsonValue, TenantTx } from '@waggle/db';
import type { ConnectionConfig } from './config';

// audit_log is append-only, so nothing a person typed may reach it: no configuration value and no display
// name. Entries say which fields and top-level keys changed, plus ids and closed vocabularies.

export async function recordConnectionChange(
  trx: TenantTx, { orgId, userId, connectionId }: { orgId: string; userId: string; connectionId: string },
  reason: 'created' | 'updated', metadata: NonNullable<AuditRecord['metadata']>,
): Promise<void> {
  await recordAudit(trx, { orgId, actor: { type: 'user', userId }, action: 'connection.changed', targetType: 'connection', targetId: connectionId, reason, metadata });
}

export function changedManifestKeys(before: FrozenConnectorManifest, after: FrozenConnectorManifest): string[] {
  return (Object.keys(after) as (keyof FrozenConnectorManifest)[]).filter((key) => !isDeepStrictEqual(before[key], after[key])).sort();
}

/** Only keys named in the patch: ConfigPatchSchema limits those to identifiers, which a stored key might not be. */
export function configKeyChanges(current: JsonValue, patch: ConnectionConfig): { config_keys_set: string[]; config_keys_removed: string[] } {
  const before = new Map(typeof current === 'object' && current !== null && !Array.isArray(current) ? Object.entries(current) : []);
  const keys = Object.keys(patch).sort();
  return {
    config_keys_set: keys.filter((key) => patch[key] !== null && !isDeepStrictEqual(before.get(key), patch[key])),
    config_keys_removed: keys.filter((key) => patch[key] === null && before.has(key)),
  };
}
