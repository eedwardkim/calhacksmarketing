import { randomBytes } from 'node:crypto';
import { type ApiKeyScope, type ApiKeySettings, ConnectorCapabilityManifestSchema, type HmacKeyring, INGEST_PROVENANCES } from '@waggle/contracts';
import { type Database, isPgError, type TenantTx, withTenantTx } from '@waggle/db';
import type { Kysely, Selectable } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { AdminRuleError } from './admin-error';
import { mintApiKeyToken, sealSigningSecret } from './api-key';
import { recordAudit } from './audit';

const COLUMNS = ['id', 'program_id', 'connector_id', 'key_prefix', 'scope', 'last_four', 'expires_at', 'revoked_at', 'created_at'] as const;
const PREFIX_ATTEMPTS = 3;

type ApiKeyRow = Pick<Selectable<Database['api_key']>, (typeof COLUMNS)[number]>;

function toSettings(row: ApiKeyRow): ApiKeySettings {
  return {
    ...row,
    expires_at: row.expires_at?.toISOString() ?? null,
    revoked_at: row.revoked_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
  };
}

/** The log can never be corrected, so it gets no part of the token: not the hash and not last_four either. */
function auditMetadata({ scope, key_prefix, program_id, connector_id, expires_at }: ApiKeyRow) {
  return { scope, key_prefix, program_id, connector_id, has_expiry: expires_at !== null };
}

export async function listApiKeys(trx: TenantTx, orgId: string): Promise<ApiKeySettings[]> {
  const rows = await trx.selectFrom('api_key').select(COLUMNS).where('org_id', '=', orgId).orderBy('created_at', 'desc').orderBy('id', 'desc').execute();
  return rows.map(toSettings);
}

export interface CreateApiKeyInput {
  orgId: string;
  actorUserId: string;
  scope: ApiKeyScope;
  programId: string | null;
  connectorId: string | null;
  expiresAt: Date | null;
}

export interface CreatedApiKey {
  key: ApiKeySettings;
  /** Both exist in this return value only; neither can be read back later. */
  token: string;
  signingSecret: Uint8Array;
}

export async function createApiKey(db: Kysely<Database>, keyring: HmacKeyring, input: CreateApiKeyInput): Promise<CreatedApiKey> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await withTenantTx(db, input.orgId, (trx) => insertApiKey(trx, keyring, input));
    } catch (error) {
      // key_prefix is unique across tenants. A fresh one is drawn instead of reporting the collision.
      if (attempt >= PREFIX_ATTEMPTS || !isPgError(error, '23505', 'api_key_key_prefix_key')) throw error;
    }
  }
}

async function insertApiKey(trx: TenantTx, keyring: HmacKeyring, input: CreateApiKeyInput): Promise<CreatedApiKey> {
  const { orgId, scope, programId, connectorId } = input;
  await assertBinding(trx, input);

  const id = uuidv7();
  const { token, keyPrefix, keyHash, lastFour } = mintApiKeyToken(scope);
  const signingSecret = randomBytes(32);
  const row = await trx
    .insertInto('api_key')
    .values({
      org_id: orgId, id, program_id: programId, connector_id: connectorId, key_prefix: keyPrefix, key_hash: keyHash,
      signing_secret_enc: sealSigningSecret(keyring, { orgId, apiKeyId: id, keyPrefix }, signingSecret),
      scope, last_four: lastFour, expires_at: input.expiresAt,
    })
    .returning(COLUMNS)
    .executeTakeFirstOrThrow();
  await recordAudit(trx, {
    orgId, actor: { type: 'user', userId: input.actorUserId }, action: 'api_key.created',
    targetType: 'api_key', targetId: id, metadata: auditMetadata(row),
  });
  return { key: toSettings(row), token, signingSecret };
}

/** The same binding rules ingest applies to every request (V3 §4.1), so that no key is born unusable. */
async function assertBinding(trx: TenantTx, { orgId, scope, programId, connectorId }: CreateApiKeyInput): Promise<void> {
  if (programId !== null) {
    const program = await trx.selectFrom('program').select('id').where('org_id', '=', orgId).where('id', '=', programId).executeTakeFirst();
    if (!program) throw new AdminRuleError('unknown_program');
  }
  if (connectorId === null) {
    if (scope === 'ingest') throw new AdminRuleError('connector_required');
    return;
  }
  const connection = await trx
    .selectFrom('connection').select(['program_id', 'status', 'capability_manifest_json']).where('org_id', '=', orgId).where('id', '=', connectorId).executeTakeFirst();
  if (!connection) throw new AdminRuleError('unknown_connection');
  const sameProgram = programId === null || connection.program_id === null || connection.program_id === programId;
  if (connection.status === 'disabled' || !sameProgram) throw new AdminRuleError('connection_unusable');
  if (scope === 'ingest' && !reportsConversions(connection.capability_manifest_json)) throw new AdminRuleError('connection_not_ingest_capable');
}

/** Provider-only classes and damaged manifests are what ingest answers with forbidden_scope. */
function reportsConversions(storedManifest: unknown): boolean {
  const manifest = ConnectorCapabilityManifestSchema.safeParse(storedManifest);
  return manifest.success && (INGEST_PROVENANCES as readonly string[]).includes(manifest.data.data_provenance_class);
}

/** Idempotent. The row stays, because audit entries refer to it. */
export async function revokeApiKey(trx: TenantTx, orgId: string, apiKeyId: string, actorUserId: string): Promise<ApiKeySettings> {
  const revoked = await trx
    .updateTable('api_key').set({ revoked_at: new Date() })
    .where('org_id', '=', orgId).where('id', '=', apiKeyId).where('revoked_at', 'is', null)
    .returning(COLUMNS).executeTakeFirst();
  if (!revoked) {
    const existing = await trx.selectFrom('api_key').select(COLUMNS).where('org_id', '=', orgId).where('id', '=', apiKeyId).executeTakeFirst();
    if (!existing) throw new AdminRuleError('not_found');
    return toSettings(existing);
  }
  await recordAudit(trx, {
    orgId, actor: { type: 'user', userId: actorUserId }, action: 'api_key.revoked',
    targetType: 'api_key', targetId: apiKeyId, metadata: auditMetadata(revoked),
  });
  return toSettings(revoked);
}
