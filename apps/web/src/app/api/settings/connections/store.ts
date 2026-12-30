import { AdminRuleError, recordAudit } from '@waggle/auth';
import {
  assertProgramModeAllowed, assertStagesSupported, ConnectorRuleError, type DeliveryWebhookDefinition, forcesM0, type FrozenConnectorManifest,
  readStoredManifest, requiresProgramBinding,
} from '@waggle/connector-sdk';
import type { ConnectionSettings } from '@waggle/contracts/dtos';
import type { VaultPort } from '@waggle/contracts/ports';
import type { Database, TenantTx } from '@waggle/db';
import type { Selectable } from 'kysely';
import { ApiError } from '../../../../lib/errors';

export type ConnectionRow = Selectable<Database['connection']>;

export async function lockConnection(trx: TenantTx, orgId: string, id: string): Promise<ConnectionRow> {
  const row = await trx.selectFrom('connection').selectAll().where('org_id', '=', orgId).where('id', '=', id).forUpdate().executeTakeFirst();
  if (!row) throw new AdminRuleError('not_found');
  return row;
}

export async function loadConnections(trx: TenantTx, orgId: string, id?: string): Promise<ConnectionSettings[]> {
  let connections = trx.selectFrom('connection').selectAll().where('org_id', '=', orgId).orderBy('created_at').orderBy('id');
  let secrets = trx
    .selectFrom('connection_secret')
    .select(['connection_id', 'secret_name', 'provider', 'key_version', 'last_four', 'updated_at'])
    .where('org_id', '=', orgId)
    .orderBy('secret_name');
  if (id !== undefined) {
    connections = connections.where('id', '=', id);
    secrets = secrets.where('connection_id', '=', id);
  }
  const rows = await connections.execute();
  const allSecrets = await secrets.execute();
  return rows.map((row): ConnectionSettings => {
    const stored = readStoredManifest(row.capability_manifest_json);
    return {
      id: row.id,
      program_id: row.program_id,
      connector_type: row.connector_type,
      display_name: row.display_name,
      // A malformed manifest grants nothing at runtime, so the connection is shown as broken, not as active.
      status: stored.valid ? row.status : 'error',
      capability_manifest: structuredClone(stored.manifest) as ConnectionSettings['capability_manifest'],
      last_sync_at: row.last_sync_at?.toISOString() ?? null,
      last_test_status: row.last_test_status,
      last_test_at: row.last_test_at?.toISOString() ?? null,
      last_error_class: stored.valid ? row.last_error_class : 'invalid_capability_manifest',
      secrets: allSecrets
        .filter((secret) => secret.connection_id === row.id)
        .map(({ connection_id: _, updated_at, ...secret }) => ({ ...secret, updated_at: updated_at.toISOString() })),
    };
  });
}

export async function loadConnection(trx: TenantTx, orgId: string, id: string): Promise<ConnectionSettings> {
  const [connection] = await loadConnections(trx, orgId, id);
  if (!connection) throw new AdminRuleError('not_found');
  return connection;
}

/** Whether a connection with these capabilities may serve this program (V3 §2.4). */
export async function assertProgramFit(
  trx: TenantTx, orgId: string,
  { programId, manifest, deliveryWebhook }: { programId: string | null; manifest: FrozenConnectorManifest; deliveryWebhook: DeliveryWebhookDefinition | undefined },
): Promise<void> {
  if (programId === null) {
    // An age lock without a program would lock nothing.
    if (requiresProgramBinding(manifest) || forcesM0(manifest) || deliveryWebhook?.requiresProgramBinding) {
      throw new ApiError(422, 'program_required', 'This connection has to be assigned to a program.');
    }
    return;
  }
  const modes = trx.selectFrom('program').select(['privacy_mode', 'cookie_mode']).where('org_id', '=', orgId).where('id', '=', programId);
  // Locked, so that a mode change of the program waits for this connection to be stored, or this one for the mode.
  const program = await (forcesM0(manifest) ? modes.forShare() : modes).executeTakeFirst();
  if (!program) throw new AdminRuleError('unknown_program');
  const stages = await trx
    .selectFrom('program_stage').select(['key', 'is_decision_blind', 'is_repeatable']).where('org_id', '=', orgId).where('program_id', '=', programId).execute();
  try {
    assertProgramModeAllowed(manifest, program);
    assertStagesSupported(manifest, stages);
  } catch (error) {
    if (!(error instanceof ConnectorRuleError)) throw error;
    throw new ApiError(409, error.code, 'This connection does not support how the program is configured. Check its capabilities, stages and privacy mode.');
  }
}

export interface SecretInput {
  secret_name: string;
  provider?: string | undefined;
  value: string;
}

export interface SecretSealer {
  /** Encrypt only: this process never holds the private wrapping key (V3 §8 #1). */
  vault: Pick<VaultPort, 'encryptSecret'>;
  /** Id of the public key the vault seals with; stored with every secret. */
  wrapKeyVersion: number;
}

/** Encrypts and stores one secret as the next key version. The caller holds the lock on the connection row. */
export async function writeSecret(
  trx: TenantTx, { vault, wrapKeyVersion }: SecretSealer, orgId: string, actorUserId: string, connection: Pick<ConnectionRow, 'id' | 'connector_type'>, input: SecretInput,
): Promise<void> {
  const { secret_name } = input;
  const provider = input.provider ?? connection.connector_type;
  const existing = await trx
    .selectFrom('connection_secret').select('key_version')
    .where('org_id', '=', orgId).where('connection_id', '=', connection.id).where('secret_name', '=', secret_name).executeTakeFirst();
  const envelope = await vault.encryptSecret(
    { orgId, connectionId: connection.id, secretName: secret_name, provider, keyVersion: (existing?.key_version ?? 0) + 1, wrapKeyVersion },
    Buffer.from(input.value, 'utf8'),
  );
  const stored = { ...envelope, provider, last_four: lastFour(input.value), updated_at: new Date() };
  await trx.insertInto('connection_secret').values({ org_id: orgId, connection_id: connection.id, secret_name, ...stored })
    .onConflict((oc) => oc.columns(['org_id', 'connection_id', 'secret_name']).doUpdateSet(stored)).execute();
  await recordAudit(trx, {
    orgId, actor: { type: 'user', userId: actorUserId }, action: 'secret.rotated', targetType: 'connection', targetId: connection.id,
    reason: existing ? 'rotated' : 'created', metadata: { secret_name, provider, key_version: envelope.key_version },
  });
}

/** Four characters of a short secret would give away too much of it. */
function lastFour(value: string): string {
  const characters = Array.from(value.trimEnd());
  return characters.length >= 16 ? characters.slice(-4).join('') : '****';
}
