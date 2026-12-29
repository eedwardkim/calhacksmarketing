import { openSigningSecret, verifyApiKey } from '@waggle/auth';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { orgRoute } from '../roles/_lib/org-request';
import { createRouteHarness, type RouteHarness, send } from '../roles/_lib/route-harness';
import { ApiKeyCreatedSchema, ApiKeyListSchema, deleteApiKey, getApiKeys, postApiKey } from './handlers';

let h: RouteHarness;
let cookie: string;
beforeAll(async () => {
  h = await createRouteHarness(inject('templateDatabase'));
  await h.setRoles(h.a, h.a.userId, { member: 'admin' });
  cookie = await h.cookieFor(h.a.userId);
});
afterAll(() => h?.close());
const GET = orgRoute(() => h.deps, getApiKeys);
const POST = orgRoute(() => h.deps, postApiKey);
const DELETE = orgRoute(() => h.deps, deleteApiKey);
const code = (response: { status: number; body: { error?: { code: string } } }) => `${response.status} ${response.body.error?.code ?? 'ok'}`;

describe('/api/settings/api-keys', () => {
  it('shows both secrets once, on creation, and never logs them', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
    const response = await send(POST, { cookie, body: { scope: 'ingest', connector_id: h.a.connectionId, program_id: h.a.programId } });
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const { key, token, signing_secret } = ApiKeyCreatedSchema.parse(response.body);

    const verified = await verifyApiKey(h.db, token, 'ingest');
    if (!verified.ok || !verified.key.signingSecretEnc) throw new Error('the key did not verify');
    expect(Buffer.from(openSigningSecret(h.deps.signingKeyring, verified.key, verified.key.signingSecretEnc)).toString('base64url')).toBe(signing_secret);

    const listed = await send(GET, { cookie });
    expect(ApiKeyListSchema.parse(listed.body).items).toContainEqual(key);
    const revoked = await send(DELETE, { cookie, method: 'DELETE', params: { id: key.id } });
    expect(revoked.body.revoked_at).not.toBeNull();
    expect((await verifyApiKey(h.db, token, 'ingest')).ok).toBe(false);

    const everywhere = JSON.stringify([listed.body, revoked.body, await h.auditOf(h.a), logs.map((log) => log.mock.calls)]);
    for (const secret of [token, token.slice(-32), signing_secret]) expect(everywhere).not.toContain(secret);
    vi.restoreAllMocks();
  });

  it('records creation and revocation once each, with nothing that belongs to the token', async () => {
    const bound = { scope: 'ingest', connector_id: h.a.connectionId, program_id: h.a.programId };
    const { key } = ApiKeyCreatedSchema.parse((await send(POST, { cookie, body: { ...bound, expires_at: '2999-01-01T00:00:00Z' } })).body);
    for (let i = 0; i < 2; i += 1) expect((await send(DELETE, { cookie, method: 'DELETE', params: { id: key.id } })).status).toBe(200);
    const entry = { actor_user_id: h.a.userId, target_type: 'api_key', target_id: key.id, reason: null, metadata_json: { ...bound, key_prefix: key.key_prefix, has_expiry: true } };
    // toEqual: an extra field such as last_four, token or key_hash fails here.
    expect((await h.auditOf(h.a)).filter((row) => row.target_id === key.id)).toEqual([{ action: 'api_key.created', ...entry }, { action: 'api_key.revoked', ...entry }]);
  });

  it.each([
    [{ scope: 'edge_ingest' }, '422 invalid_request'],
    [{ scope: 'ingest' }, '422 connector_required'],
    [{ scope: 'query', expires_at: '2020-01-01T00:00:00Z' }, '422 invalid_request'],
    [{ scope: 'query', key_prefix: 'chosen00' }, '422 invalid_request'],
    [{ scope: 'query', program_id: '01940000-0000-7000-8000-00000000dead' }, '422 unknown_program'],
  ])('refuses %j', async (body, expected) => {
    expect(code(await send(POST, { cookie, body }))).toBe(expected);
  });

  it('answers a foreign connection exactly like a missing one', async () => {
    const attempt = (connector_id: string) => send(POST, { cookie, body: { scope: 'ingest', connector_id } });
    const [foreign, missing] = [await attempt(h.b.connectionId), await attempt(crypto.randomUUID())];
    expect(foreign.status).toBe(422);
    expect(foreign.body).toEqual(missing.body);
  });

  it('needs owner or admin and a fresh sign-in', async () => {
    const stale = await h.cookieFor(h.a.userId, 301);
    expect(code(await send(POST, { cookie: stale, body: { scope: 'query', stepUp: true } }))).toBe('403 step_up_required');
    expect(code(await send(DELETE, { cookie: stale, method: 'DELETE', params: { id: h.a.connectionId } }))).toBe('403 step_up_required');
    const analyst = await h.createUser();
    await h.setRoles(h.a, analyst, { member: 'analyst' });
    const other = await h.cookieFor(analyst);
    expect([code(await send(GET, { cookie: other })), code(await send(POST, { cookie: other, body: { scope: 'query' } }))]).toEqual(['403 forbidden', '403 forbidden']);
  });
});
