import { readStoredManifest } from '@waggle/connector-sdk';
import { UuidSchema } from '@waggle/contracts/primitives';
import { type Database, type JsonValue, type TenantTx, withTenantTx } from '@waggle/db';
import type { Selectable } from 'kysely';
import { z } from 'zod';
import type { WorkerDeps } from '../container';
import { JobError } from '../report';
import { loadSecrets, secretAad, secretEnvelope, type StoredSecret } from '../secrets';

export const ConnectionPayloadSchema = z.object({ org_id: UuidSchema, connection_id: UuidSchema });

export interface LoadedConnection {
  row: Selectable<Database['connection']>;
  secrets: StoredSecret[];
}

export function loadConnection(deps: Pick<WorkerDeps, 'db'>, orgId: string, id: string): Promise<LoadedConnection | null> {
  return withTenantTx(deps.db, orgId, async (trx: TenantTx) => {
    const row = await trx.selectFrom('connection').selectAll().where('org_id', '=', orgId).where('id', '=', id).executeTakeFirst();
    return row ? { row, secrets: await loadSecrets(trx, orgId, id) } : null;
  });
}

/**
 * What has to be true before a connection may be used at all. A stored manifest that does not parse grants
 * nothing, so its connection does not work either.
 */
export function assertUsable(
  { connectors, deliveryWebhooks, requiredConfig }: Pick<WorkerDeps, 'connectors' | 'deliveryWebhooks' | 'requiredConfig'>, { row }: LoadedConnection,
): void {
  if (!readStoredManifest(row.capability_manifest_json).valid) throw new JobError('invalid_capability_manifest');
  const webhook = deliveryWebhooks.lookup(row.connector_type);
  if (!webhook && !connectors.lookup(row.connector_type)) throw new JobError('unknown_connector_type');
  // The settings API accepts a webhook that is still missing keys. It just cannot receive anything yet.
  const schemas = [webhook?.configSchema, requiredConfig.get(row.connector_type)];
  if (schemas.some((schema) => schema && !schema.safeParse(row.config_json).success)) throw new JobError('invalid_config');
}

/** Plaintext stays in the returned map. The caller must neither log nor store it. */
export async function decryptSecrets({ vault }: Pick<WorkerDeps, 'vault'>, secrets: readonly StoredSecret[]): Promise<Map<string, Uint8Array>> {
  const plain = new Map<string, Uint8Array>();
  for (const secret of secrets) plain.set(secret.secret_name, await vault.decryptSecret(secretAad(secret), secretEnvelope(secret)));
  return plain;
}

const URL_KEY = /(?:^|_)(?:url|uri|endpoint|webhook)$/;
const ABSOLUTE_URL = /^\s*[a-z][a-z0-9+.-]*:\/\//i;

/** Every outbound target in a configuration, by the same rule with which the settings API accepted it. */
export function outboundTargets(config: JsonValue, name = ''): string[] {
  if (typeof config === 'string') return URL_KEY.test(name.toLowerCase()) || ABSOLUTE_URL.test(config) ? [config] : [];
  if (Array.isArray(config)) return config.flatMap((entry) => outboundTargets(entry, name));
  if (typeof config === 'object' && config !== null) return Object.entries(config).flatMap(([key, entry]) => outboundTargets(entry, key));
  return [];
}
