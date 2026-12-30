import { recordAudit, ROLE_ADMINS } from '@waggle/auth';
import { type ConnectorRegistry, type DeliveryWebhookRegistry, DISABLED_MANIFEST, type HostResolver, readStoredManifest } from '@waggle/connector-sdk';
import { ConnectionSettingsSchema } from '@waggle/contracts/dtos';
import { ConnectorCapabilityManifestSchema } from '@waggle/contracts/manifest';
import { UuidSchema } from '@waggle/contracts/primitives';
import { enqueueWorkerJob, isPgError, type TenantTx, withTenantTx } from '@waggle/db';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { getContainer } from '../../../../lib/container';
import { getWebEnv } from '../../../../lib/env';
import { ApiError } from '../../../../lib/errors';
import { enforceRateLimit, type OrgCall, type OrgRouteDeps, orgRouteDeps, parseId, readJson, respond } from '../roles/_lib/org-request';
import { changedManifestKeys, configKeyChanges, recordConnectionChange } from './audit-trail';
import { assertWithinRegistered } from './capability-ceiling';
import { assertConfigAllowed, ConfigPatchSchema, mergeConfig, systemResolver } from './config';
import { assertProgramFit, loadConnection, loadConnections, lockConnection, type SecretSealer, writeSecret } from './store';

export interface ConnectionRouteDeps extends OrgRouteDeps, SecretSealer {
  connectors: ConnectorRegistry;
  deliveryWebhooks: DeliveryWebhookRegistry;
  resolveHost: HostResolver;
}

export function connectionRouteDeps(): ConnectionRouteDeps {
  const { connectors, deliveryWebhooks, vault } = getContainer();
  return { ...orgRouteDeps(), connectors, deliveryWebhooks, vault, wrapKeyVersion: getWebEnv().VAULT_WRAP_PUBLIC_KID, resolveHost: systemResolver };
}

export const ConnectionListSchema = z.strictObject({ items: z.array(ConnectionSettingsSchema) });

const IdentifierSchema = z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/);
const DisplayNameSchema = z.string().trim().min(1).max(120);
const SecretBodySchema = z.strictObject({
  secret_name: IdentifierSchema,
  provider: IdentifierSchema.optional(),
  value: z.string().min(1).max(16_384),
});
const CreateBodySchema = z.strictObject({
  program_id: UuidSchema.toLowerCase().nullable().default(null),
  connector_type: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  display_name: DisplayNameSchema,
  /** Defaults to what the connector type declares, which is also the limit, or to no capabilities for a type this build does not know. */
  capability_manifest: ConnectorCapabilityManifestSchema.optional(),
  config: ConfigPatchSchema.default({}),
  secrets: z.array(SecretBodySchema).max(10).default([])
    .refine((secrets) => new Set(secrets.map((secret) => secret.secret_name)).size === secrets.length),
});
const PatchBodySchema = z
  .strictObject({
    program_id: UuidSchema.toLowerCase().nullable(),
    display_name: DisplayNameSchema,
    status: z.enum(['active', 'disabled']),
    capability_manifest: ConnectorCapabilityManifestSchema,
    config: ConfigPatchSchema,
  })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0);

type ConnectionCall = OrgCall<{ id: string }>;

export async function getConnections({ orgId, userId }: OrgCall<unknown>, { db, authGuard }: ConnectionRouteDeps): Promise<Response> {
  await authGuard.requireRole({ userId, orgId }, ROLE_ADMINS);
  return respond(ConnectionListSchema, { items: await withTenantTx(db, orgId, (trx) => loadConnections(trx, orgId)) });
}

/** Also polled after a test, for last_test_status, last_test_at and last_error_class. */
export async function getConnection({ params, orgId, userId }: ConnectionCall, { db, authGuard }: ConnectionRouteDeps): Promise<Response> {
  const id = parseId(params.id);
  await authGuard.requireRole({ userId, orgId }, ROLE_ADMINS);
  return respond(ConnectionSettingsSchema, await withTenantTx(db, orgId, (trx) => loadConnection(trx, orgId, id)));
}

export async function postConnection({ req, orgId, userId, assertFreshSignIn }: OrgCall<unknown>, deps: ConnectionRouteDeps): Promise<Response> {
  assertFreshSignIn();
  await deps.authGuard.requireRole({ userId, orgId }, ROLE_ADMINS);
  const body = await readJson(req, CreateBodySchema);
  const { connector_type, program_id } = body;
  const manifest = body.capability_manifest ?? deps.connectors.lookup(connector_type) ?? DISABLED_MANIFEST;
  assertWithinRegistered(deps, connector_type, manifest);
  const deliveryWebhook = deps.deliveryWebhooks.lookup(connector_type);
  const config = mergeConfig({}, body.config);
  await assertConfigAllowed(deliveryWebhook, config, deps.resolveHost); // before the transaction: DNS must not hold a connection

  const id = uuidv7();
  const created = await withTenantTx(deps.db, orgId, async (trx) => {
    await assertProgramFit(trx, orgId, { programId: program_id, manifest, deliveryWebhook });
    await trx.insertInto('connection').values({
      org_id: orgId, id, program_id, connector_type, display_name: body.display_name,
      capability_manifest_json: { ...manifest }, config_json: config, status: 'pending',
    }).execute();
    await recordConnectionChange(trx, { orgId, userId, connectionId: id }, 'created', {
      connector_type, program_id, status: 'pending',
      manifest_changed_keys: changedManifestKeys(DISABLED_MANIFEST, manifest), // that is, what it was granted
      ...configKeyChanges({}, config),
      secret_count: body.secrets.length,
    });
    for (const secret of body.secrets) await writeSecret(trx, deps, orgId, userId, { id, connector_type }, secret);
    return loadConnection(trx, orgId, id);
  });
  return respond(ConnectionSettingsSchema, created, 201);
}

export async function patchConnection({ req, params, orgId, userId, assertFreshSignIn }: ConnectionCall, deps: ConnectionRouteDeps): Promise<Response> {
  // Step-up for every edit: a changed URL decides where the stored credential is sent.
  assertFreshSignIn();
  const id = parseId(params.id);
  await deps.authGuard.requireRole({ userId, orgId }, ROLE_ADMINS);
  const { config: configPatch, capability_manifest, ...columns } = await readJson(req, PatchBodySchema);
  if (configPatch) {
    const { connector_type } = await withTenantTx(deps.db, orgId, (trx) => loadConnection(trx, orgId, id));
    await assertConfigAllowed(deps.deliveryWebhooks.lookup(connector_type), mergeConfig({}, configPatch), deps.resolveHost);
  }

  const updated = await withTenantTx(deps.db, orgId, async (trx) => {
    const current = await lockConnection(trx, orgId, id);
    const stored = readStoredManifest(current.capability_manifest_json);
    const manifest = capability_manifest ?? stored.manifest;
    // Switching off always works, so that a connection which no longer fits its program can be stopped.
    if (columns.status !== 'disabled' || columns.program_id !== undefined || capability_manifest) {
      if (!stored.valid && !capability_manifest) {
        throw new ApiError(409, 'invalid_capability_manifest', 'The capabilities of this connection are damaged. Set them again first.');
      }
      // The stored manifest as well: one that claims too much has to be repaired before the connection is used.
      assertWithinRegistered(deps, current.connector_type, manifest);
      const programId = columns.program_id === undefined ? current.program_id : columns.program_id;
      await assertProgramFit(trx, orgId, { programId, manifest, deliveryWebhook: deps.deliveryWebhooks.lookup(current.connector_type) });
    }
    const manifestKeys = changedManifestKeys(stored.manifest, manifest);
    const configKeys = configKeyChanges(current.config_json, configPatch ?? {});
    const next = { ...current, ...columns };
    await trx.updateTable('connection').set({
      ...columns,
      ...(capability_manifest && { capability_manifest_json: { ...capability_manifest } }),
      ...(configPatch && { config_json: mergeConfig(current.config_json, configPatch) }),
    }).where('org_id', '=', orgId).where('id', '=', id).execute();
    await recordConnectionChange(trx, { orgId, userId, connectionId: id }, 'updated', {
      changed_fields: [
        ...(['program_id', 'display_name', 'status'] as const).filter((field) => next[field] !== current[field]),
        // Replacing a damaged manifest is a change even when it grants as little as the damaged one did.
        ...(manifestKeys.length > 0 || (capability_manifest && !stored.valid) ? ['capability_manifest'] : []),
        ...(configKeys.config_keys_set.length + configKeys.config_keys_removed.length > 0 ? ['config'] : []),
      ],
      connector_type: current.connector_type,
      previous_program_id: current.program_id, program_id: next.program_id,
      previous_status: current.status, status: next.status,
      manifest_changed_keys: manifestKeys,
      ...configKeys,
    });
    return loadConnection(trx, orgId, id);
  });
  return respond(ConnectionSettingsSchema, updated);
}

export async function deleteConnection({ params, orgId, userId, assertFreshSignIn }: ConnectionCall, { db, authGuard }: ConnectionRouteDeps): Promise<Response> {
  assertFreshSignIn();
  const id = parseId(params.id);
  await authGuard.requireRole({ userId, orgId }, ROLE_ADMINS);
  try {
    await withTenantTx(db, orgId, (trx) => removeConnection(trx, orgId, id, userId));
  } catch (error) {
    // API keys, synced metrics and delivery logs refer to the row. History is never cascaded away.
    if (isPgError(error, '23503')) {
      throw new ApiError(409, 'connection_in_use', 'This connection already has API keys or data. Disable it instead.');
    }
    throw error;
  }
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

async function removeConnection(trx: TenantTx, orgId: string, id: string, userId: string): Promise<void> {
  const { connector_type, program_id } = await lockConnection(trx, orgId, id);
  const secrets = await trx.deleteFrom('connection_secret').where('org_id', '=', orgId).where('connection_id', '=', id).returning('secret_name').execute();
  await trx.deleteFrom('connection').where('org_id', '=', orgId).where('id', '=', id).execute();
  await recordAudit(trx, {
    orgId, actor: { type: 'user', userId }, action: 'connection.deleted', targetType: 'connection', targetId: id, rowCount: secrets.length,
    metadata: { connector_type, program_id, deleted_secret_names: secrets.map((secret) => secret.secret_name).sort() },
  });
}

/** Creates or rotates one secret. The value goes straight into the vault envelope; only last_four comes back. */
export async function putSecret({ req, params, orgId, userId, assertFreshSignIn }: ConnectionCall, deps: ConnectionRouteDeps): Promise<Response> {
  assertFreshSignIn();
  const id = parseId(params.id);
  await deps.authGuard.requireRole({ userId, orgId }, ROLE_ADMINS);
  const body = await readJson(req, SecretBodySchema);
  const connection = await withTenantTx(deps.db, orgId, async (trx) => {
    await writeSecret(trx, deps, orgId, userId, await lockConnection(trx, orgId, id), body);
    return loadConnection(trx, orgId, id);
  });
  return respond(ConnectionSettingsSchema, connection);
}

/** Only marks the test as pending and queues it. The worker alone can decrypt the credential and connect. */
export async function postConnectionTest({ params, orgId, userId }: ConnectionCall, deps: ConnectionRouteDeps): Promise<Response> {
  const id = parseId(params.id);
  await deps.authGuard.requireRole({ userId, orgId }, ROLE_ADMINS);
  await enforceRateLimit(deps, { orgId, userId }, 'connection.test', 20, 60);
  const connection = await withTenantTx(deps.db, orgId, async (trx) => {
    await lockConnection(trx, orgId, id);
    await trx.updateTable('connection').set({ last_test_status: 'pending' }).where('org_id', '=', orgId).where('id', '=', id).execute();
    await enqueueWorkerJob(trx, { task: 'connector.test_connection', orgId, payload: { connection_id: id }, jobKey: `connector.test_connection:${id}` });
    return loadConnection(trx, orgId, id);
  });
  return respond(ConnectionSettingsSchema, connection, 202);
}
