import type { Database, JsonValue, TenantTx } from '@waggle/db';
import type { Insertable } from 'kysely';
import { v7 as uuidv7 } from 'uuid';

/** Structural metadata only: ids, versions, closed vocabularies and counts, never a value (V3 §5.3 audit_log). */
export async function recordSystemAudit(
  trx: TenantTx,
  entry: {
    orgId: string; action: Insertable<Database['audit_log']>['action']; targetType: string; targetId: string; rowCount?: number; reason?: string;
    metadata: Record<string, JsonValue>;
  },
): Promise<void> {
  await trx
    .insertInto('audit_log')
    .values({
      org_id: entry.orgId, id: uuidv7(), actor_type: 'system', actor_user_id: null, actor_api_key_id: null, action: entry.action,
      target_type: entry.targetType, target_id: entry.targetId, row_count: entry.rowCount ?? null, reason: entry.reason ?? null,
      metadata_json: JSON.stringify(entry.metadata),
    })
    .execute();
}
