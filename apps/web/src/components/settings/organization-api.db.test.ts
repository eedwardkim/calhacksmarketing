import { createConnectorRegistry, webhookGenericConnector } from '@waggle/connector-sdk';
import { ConnectionSettingsSchema } from '@waggle/contracts/dtos';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { getAudit } from '../../app/api/audit/handlers';
import { deleteApiKey, postApiKey } from '../../app/api/settings/api-keys/handlers';
import { patchConnection, postConnection, postConnectionTest, putSecret } from '../../app/api/settings/connections/handlers';
import { orgRoute } from '../../app/api/settings/roles/_lib/org-request';
import { canary, createRouteHarness, type RouteHarness, send } from '../../app/api/settings/roles/_lib/route-harness';
import { deleteRole, postRole } from '../../app/api/settings/roles/handlers';
import { apiKeyBody } from './api-keys/api-key-form';
import { connectionCreateBody, connectionPatchBody, secretBody } from './connections/connection-form';
import { capabilityBody, capabilityFields } from './connections/manifest';
import type { FormResult } from './form/checks';
import { AUDIT_ACTION_LABELS } from './privacy/audit-entries';
import { roleBody } from './roles/role-form';
import { WEBHOOK } from './testing';

// The same as program-api.db.test.ts, for the routes about the whole organization.

let h: RouteHarness;
let cookie: string;
beforeAll(async () => {
  h = await createRouteHarness(inject('templateDatabase'));
  h.deps.connectors = createConnectorRegistry([webhookGenericConnector]);
  await h.setRoles(h.a, h.a.userId, { member: 'owner' });
  cookie = await h.cookieFor(h.a.userId);
});
afterAll(() => h?.close());

const bodyOf = <T>(read: FormResult<T>): T => {
  if (!read.ok) throw new Error(`the form has errors: ${JSON.stringify(read)}`);
  return read.body;
};

it('connections, their capabilities, secrets, tests and keys', async () => {
  const values = { connector_type: WEBHOOK.type, display_name: 'Shop', program_id: h.a.programId, config: '{"region": "eu"}' };
  const created = await send(orgRoute(() => h.deps, postConnection), { cookie, body: bodyOf(connectionCreateBody(values)) });
  expect(created.status).toBe(201);
  const stored = ConnectionSettingsSchema.parse(created.body);
  const params = { id: stored.id };
  const patch = (body: unknown) => send(orgRoute(() => h.deps, patchConnection), { cookie, method: 'PATCH', params, body });

  const edit = { display_name: 'Shop 2', program_id: h.a.programId, config: '{"region": null}', status: 'active' } as const;
  expect(await patch(bodyOf(connectionPatchBody(stored, edit)))).toMatchObject({ status: 200, body: { display_name: 'Shop 2', status: 'active' } });
  expect(capabilityBody(stored, WEBHOOK, capabilityFields(stored, WEBHOOK)).ok).toBe(false); // nothing is lost between answer and form
  const less = { ...capabilityFields(stored, WEBHOOK), supports_repeat_conversions: false };
  expect(await patch(bodyOf(capabilityBody(stored, WEBHOOK, less)))).toMatchObject({ status: 200, body: { capability_manifest: { supports_repeat_conversions: false } } });

  const value = canary();
  const secret = await send(orgRoute(() => h.deps, putSecret), { cookie, method: 'PUT', params, body: bodyOf(secretBody({ secret_name: 'api_key', value })) });
  expect(secret).toMatchObject({ status: 200, body: { secrets: [{ secret_name: 'api_key', last_four: value.slice(-4) }] } });
  const tested = await send(orgRoute(() => h.deps, postConnectionTest), { cookie, method: 'POST', params });
  expect([tested.status, ConnectionSettingsSchema.parse(tested.body).last_test_status]).toEqual([202, 'pending']);

  const expires = new Date(Date.now() + 86_400_000).toISOString().slice(0, 16);
  const key = bodyOf(apiKeyBody({ scope: 'ingest', program_id: h.a.programId, connector_id: stored.id, expires_at: expires }, Date.now()));
  const made = await send(orgRoute(() => h.deps, postApiKey), { cookie, body: key });
  expect(made).toMatchObject({ status: 201, body: { key: { expires_at: `${expires}:00.000Z` } } });
  const revoked = await send(orgRoute(() => h.deps, deleteApiKey), { cookie, method: 'DELETE', params: { id: made.body.key.id as string } });
  expect(revoked.body.revoked_at).not.toBeNull();
});

it('roles, with the warning about a conflict', async () => {
  const user_id = await h.createUser();
  const give = (program_id: string, role: 'reviewer' | 'outreach') =>
    send(orgRoute(() => h.deps, postRole), { cookie, body: bodyOf(roleBody({ user_id, program_id, role, can_export_contacts: true })) });
  expect(await give('', 'reviewer')).toMatchObject({ status: 200, body: { warning: null, assignment: { program_id: null, can_export_contacts: false } } });
  expect(await give(h.a.programId, 'outreach')).toMatchObject({ status: 200, body: { warning: 'reviewer_outreach_conflict', assignment: { can_export_contacts: true } } });
  const removed = await send(orgRoute(() => h.deps, deleteRole), { cookie, method: 'DELETE', params: { userId: user_id }, query: { program_id: h.a.programId } });
  expect(removed.status).toBe(204);
});

it('accepts every action of the audit filter', async () => {
  for (const action of Object.keys(AUDIT_ACTION_LABELS)) {
    expect((await send(orgRoute(() => h.deps, getAudit), { cookie, query: { limit: '50', action } })).status).toBe(200);
  }
});
