import { type TenantTx, withTenantTx } from '@waggle/db';
import { z } from 'zod';
import { recordSystemAudit } from '../audit';
import type { WorkerDeps } from '../container';
import { listActiveOrgIds } from '../orgs';
import { errorClassOf, JobError, warn } from '../report';
import { secretAad, secretEnvelope } from '../secrets';
import type { WorkerTask } from './index';

/** Without a target, secrets move to the key that web encrypts with today (docs/deploy/provision.md). */
const PayloadSchema = z.object({ target_wrap_key_version: z.int().min(0).optional() });

export const rewrapSecrets: WorkerTask = async (deps, payload, signal) => {
  const target = PayloadSchema.parse(payload ?? {}).target_wrap_key_version ?? deps.env.VAULT_WRAP_PUBLIC_KID;
  let failure: string | undefined;
  for (const orgId of await listActiveOrgIds(deps.db)) {
    const due = await withTenantTx(deps.db, orgId, (trx) =>
      trx.selectFrom('connection_secret').select(['connection_id', 'secret_name']).where('org_id', '=', orgId).where('wrap_key_version', '<>', target)
        .orderBy('connection_id').orderBy('secret_name').execute());
    for (const { connection_id, secret_name } of due) {
      if (signal.aborted) return; // the daily job finds the rest
      try {
        await withTenantTx(deps.db, orgId, (trx) => rewrapSecret(trx, deps, { orgId, connectionId: connection_id, secretName: secret_name, target }));
      } catch (error) {
        // The others still have to move before the old key expires.
        failure = errorClassOf(error);
        warn('a secret could not be rewrapped', { org_id: orgId, connection_id, error_class: failure });
      }
    }
  }
  if (failure !== undefined) throw new JobError(failure);
};

async function rewrapSecret(
  trx: TenantTx, { vault }: Pick<WorkerDeps, 'vault'>, { orgId, connectionId, secretName, target }: { orgId: string; connectionId: string; secretName: string; target: number },
): Promise<void> {
  // Locked: somebody may store a new value right now, which must not be overwritten with the old one.
  const row = await trx
    .selectFrom('connection_secret').selectAll()
    .where('org_id', '=', orgId).where('connection_id', '=', connectionId).where('secret_name', '=', secretName).forUpdate().executeTakeFirst();
  if (!row || row.wrap_key_version === target) return;
  const envelope = await vault.rewrapSecret(secretAad(row), secretEnvelope(row), target);
  await trx
    .updateTable('connection_secret')
    .set({ ...envelope, updated_at: new Date() })
    .where('org_id', '=', orgId).where('connection_id', '=', connectionId).where('secret_name', '=', secretName).execute();
  await recordSystemAudit(trx, {
    orgId, action: 'secret.rotated', targetType: 'connection', targetId: connectionId, reason: 'rewrapped',
    metadata: {
      secret_name: secretName, provider: row.provider, key_version: envelope.key_version,
      from_wrap_key_version: row.wrap_key_version, to_wrap_key_version: envelope.wrap_key_version,
    },
  });
}
