import { withTenantTx } from '@waggle/db';
import { sql } from 'kysely';
import { errorClassOf, JobError } from '../report';
import { assertUsable, ConnectionPayloadSchema, decryptSecrets, loadConnection, type LoadedConnection, outboundTargets } from './connection';
import type { WorkerDeps } from '../container';
import type { WorkerTask } from './index';

/**
 * Answers POST /api/settings/connections/[id]/test (V3 §8 #1): the worker alone can open the secrets and
 * reach the target. A connection that does not work is a result and not a failed job.
 */
export const testConnection: WorkerTask = async (deps, payload) => {
  const { org_id: orgId, connection_id: id } = ConnectionPayloadSchema.parse(payload);
  const connection = await loadConnection(deps, orgId, id);
  if (!connection) return; // deleted in the meantime
  const errorClass = await findProblem(deps, connection);
  await withTenantTx(deps.db, orgId, (trx) =>
    trx
      .updateTable('connection')
      .set({ last_test_status: errorClass === null ? 'ok' : 'failed', last_test_at: sql<Date>`now()`, last_error_class: errorClass })
      .where('org_id', '=', orgId)
      .where('id', '=', id)
      .execute(),
  );
};

async function findProblem(deps: WorkerDeps, connection: LoadedConnection): Promise<string | null> {
  try {
    assertUsable(deps, connection);
    const secrets = await decryptSecrets(deps, connection.secrets);
    for (const plaintext of secrets.values()) plaintext.fill(0); // that they open is all this has to know
    for (const target of outboundTargets(connection.row.config_json)) {
      // Without the credentials: whoever can edit the address could otherwise have them sent there.
      const { status } = await deps.outbound(target, { method: 'HEAD' });
      if (status >= 500) throw new JobError('target_unavailable');
    }
    return null;
  } catch (error) {
    return errorClassOf(error);
  }
}
