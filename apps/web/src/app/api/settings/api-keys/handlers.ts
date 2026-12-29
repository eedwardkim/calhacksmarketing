import { createApiKey, listApiKeys, revokeApiKey, ROLE_ADMINS } from '@waggle/auth';
import { ApiKeySettingsSchema } from '@waggle/contracts/dtos';
import { ApiKeyScopeSchema } from '@waggle/contracts/enums';
import type { HmacKeyring } from '@waggle/contracts/env';
import { Iso8601Schema, UuidSchema } from '@waggle/contracts/primitives';
import { withTenantTx } from '@waggle/db';
import { z } from 'zod';
import { getWebEnv } from '../../../../lib/env';
import { type OrgCall, type OrgRouteDeps, orgRouteDeps, parseId, readJson, respond } from '../roles/_lib/org-request';

export interface ApiKeyRouteDeps extends OrgRouteDeps {
  signingKeyring: HmacKeyring;
}

export const apiKeyRouteDeps = (): ApiKeyRouteDeps => ({ ...orgRouteDeps(), signingKeyring: getWebEnv().INGEST_HMAC_KEYS_JSON });

export const ApiKeyListSchema = z.strictObject({ items: z.array(ApiKeySettingsSchema) });
export const ApiKeyCreatedSchema = z.strictObject({
  key: ApiKeySettingsSchema,
  /** token and signing_secret appear in this one response and can never be read again. */
  token: z.string(),
  signing_secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

const CreateBodySchema = z.strictObject({
  scope: ApiKeyScopeSchema,
  program_id: UuidSchema.toLowerCase().nullable().default(null),
  connector_id: UuidSchema.toLowerCase().nullable().default(null),
  expires_at: Iso8601Schema.refine((value) => Date.parse(value) > Date.now()).nullable().default(null),
});

export async function getApiKeys({ orgId, userId }: OrgCall<unknown>, { db, authGuard }: ApiKeyRouteDeps): Promise<Response> {
  await authGuard.requireRole({ userId, orgId }, ROLE_ADMINS);
  return respond(ApiKeyListSchema, { items: await withTenantTx(db, orgId, (trx) => listApiKeys(trx, orgId)) });
}

export async function postApiKey({ req, orgId, userId, assertFreshSignIn }: OrgCall<unknown>, deps: ApiKeyRouteDeps): Promise<Response> {
  assertFreshSignIn();
  await deps.authGuard.requireRole({ userId, orgId }, ROLE_ADMINS);
  const body = await readJson(req, CreateBodySchema);
  const { key, token, signingSecret } = await createApiKey(deps.db, deps.signingKeyring, {
    orgId, actorUserId: userId, scope: body.scope, programId: body.program_id, connectorId: body.connector_id,
    expiresAt: body.expires_at === null ? null : new Date(body.expires_at),
  });
  return respond(ApiKeyCreatedSchema, { key, token, signing_secret: Buffer.from(signingSecret).toString('base64url') }, 201);
}

export async function deleteApiKey({ params, orgId, userId, assertFreshSignIn }: OrgCall<{ id: string }>, deps: ApiKeyRouteDeps): Promise<Response> {
  assertFreshSignIn();
  const id = parseId(params.id);
  await deps.authGuard.requireRole({ userId, orgId }, ROLE_ADMINS);
  return respond(ApiKeySettingsSchema, await withTenantTx(deps.db, orgId, (trx) => revokeApiKey(trx, orgId, id, userId)));
}
