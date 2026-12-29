import { createApiKey } from '@waggle/auth';
import { createConnectorRegistry, defineConnector, DISABLED_MANIFEST } from '@waggle/connector-sdk';
import { SENDGRID_CONNECTOR_TYPE } from '@waggle/connectors-sendgrid';
import { type ConnectionSettings, ConnectionSettingsSchema } from '@waggle/contracts/dtos';
import type { WrappedSecretEnvelope } from '@waggle/contracts';
import { inTenant } from '@waggle/db/testing/seed';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { orgRoute } from '../roles/_lib/org-request';
import { canary, createRouteHarness, type RouteHarness, send, WRAP_KID } from '../roles/_lib/route-harness';
import {
  ConnectionListSchema, deleteConnection, getConnection, getConnections, patchConnection, postConnection, postConnectionTest, putSecret,
} from './handlers';

let h: RouteHarness;
let cookie: string;
beforeAll(async () => {
  h = await createRouteHarness(inject('templateDatabase'));
  await h.setRoles(h.a, h.a.userId, { member: 'admin' });
  cookie = await h.cookieFor(h.a.userId);
});
afterAll(() => h?.close());

const routes = {
  list: orgRoute(() => h.deps, getConnections), create: orgRoute(() => h.deps, postConnection), read: orgRoute(() => h.deps, getConnection),
  patch: orgRoute(() => h.deps, patchConnection), remove: orgRoute(() => h.deps, deleteConnection), secret: orgRoute(() => h.deps, putSecret),
  test: orgRoute(() => h.deps, postConnectionTest),
};
const ORIGIN = { ...structuredClone(DISABLED_MANIFEST), supports_arrival_logging: true, data_provenance_class: 'origin_measured', required_retention_rules: [] };
/** Reports conversions without needing a program: the least that an ingest key can be bound to. */
const CONVERSIONS = { ...structuredClone(DISABLED_MANIFEST), data_provenance_class: 'origin_measured' };
const MINORS = { audience_age_policy: 'under_18_forced_m0' };
const create = (body: Record<string, unknown>) => send(routes.create, { cookie, body: { connector_type: 'metrics-api', display_name: 'Metrics', ...body } });
const patch = (id: string, body: Record<string, unknown>) => send(routes.patch, { cookie, method: 'PATCH', params: { id }, body });
const code = (response: { status: number; body: { error?: { code: string } } | null }) => `${response.status} ${response.body?.error?.code ?? 'ok'}`;
const sqlAs = (orgId: string, text: string, values: unknown[] = []) => inTenant(h.migrator, orgId, async () => (await h.migrator.query(text, values)).rows);
async function created(body: Record<string, unknown> = {}): Promise<ConnectionSettings> {
  const response = await create(body);
  expect(response.status).toBe(201);
  return ConnectionSettingsSchema.parse(response.body);
}
async function newProgram(columns: Record<string, unknown> = {}): Promise<string> {
  const id = uuidv7();
  const row = { org_id: h.a.orgId, id, slug: `p-${id}`, name: 'P', timezone: 'UTC', currency: 'USD', audience_age_policy: 'adult_18_plus', ...columns };
  await sqlAs(h.a.orgId, `insert into program (${Object.keys(row).join(', ')}) values (${Object.keys(row).map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  return id;
}
const storedOf = async (id: string) =>
  (await sqlAs(h.a.orgId, 'select program_id, display_name, status, capability_manifest_json as manifest from connection where id = $1', [id]))[0];
const totals = async () =>
  (await sqlAs(h.a.orgId, 'select (select count(*)::int from connection) as connections, (select count(*)::int from connection_secret) as secrets, (select count(*)::int from audit_log) as entries'))[0];
/** Every audit entry about one connection, oldest first. */
const trail = (id: string) => sqlAs(h.a.orgId, 'select action, actor_user_id, reason, row_count, metadata_json as metadata from audit_log where target_type = $1 and target_id = $2 order by created_at, id', ['connection', id]);
const addStage = (programId: string, flags: { blind?: boolean; repeatable?: boolean }) =>
  sqlAs(h.a.orgId, `insert into program_stage (org_id, id, program_id, key, label, position, stage_kind, is_terminal, is_reversible, is_funnel_eligible, is_repeatable, is_decision_blind, supports_section_progress, entry_semantics)
    values ($1, $2, $3, 's', 'S', 1, 'custom', false, false, false, $4, $5, false, $6)`,
    [h.a.orgId, uuidv7(), programId, flags.repeatable ?? false, flags.blind ?? false, flags.repeatable ? 'repeatable' : 'first_entry_only']);

describe('secrets', () => {
  it('are stored for the worker only, never echoed or logged, and rotate to a new key version', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
    const [first, second] = [canary(), canary()];
    const connection = await created({ secrets: [{ secret_name: 'api_credential', value: first }] });
    expect(connection.secrets).toEqual([expect.objectContaining({ secret_name: 'api_credential', provider: 'metrics-api', key_version: 1, last_four: first.slice(-4) })]);
    const rotated = await send(routes.secret, { cookie, method: 'PUT', params: { id: connection.id }, body: { secret_name: 'api_credential', value: second } });
    expect(rotated.status).toBe(200);
    expect(rotated.body.secrets).toEqual([expect.objectContaining({ key_version: 2, last_four: second.slice(-4) })]);

    const [row] = await sqlAs(h.a.orgId, 'select * from connection_secret where connection_id = $1', [connection.id]);
    expect(row.wrap_key_version).toBe(WRAP_KID);
    const aad = { orgId: h.a.orgId, connectionId: connection.id, secretName: 'api_credential', provider: 'metrics-api', keyVersion: 2, wrapKeyVersion: WRAP_KID };
    expect(Buffer.from(await h.workerVault.decryptSecret(aad, row as WrappedSecretEnvelope)).toString()).toBe(second);
    await expect(h.workerVault.decryptSecret({ ...aad, orgId: h.b.orgId }, row as WrappedSecretEnvelope)).rejects.toThrow();
    // The vault the web process builds cannot open what it has just written.
    await expect((h.deps.vault as typeof h.workerVault).decryptSecret(aad, row as WrappedSecretEnvelope)).rejects.toMatchObject({ code: 'private_key_unavailable' });

    const everywhere = JSON.stringify([connection, rotated.body, (await send(routes.list, { cookie })).body, await h.auditOf(h.a), row, logs.map((log) => log.mock.calls)]);
    for (const secret of [first, second, Buffer.from(second).toString('hex'), Buffer.from(second).toString('base64')]) expect(everywhere).not.toContain(secret);
    expect((await trail(connection.id)).map((entry) => [entry.action, entry.reason])).toEqual([['connection.changed', 'created'], ['secret.rotated', 'created'], ['secret.rotated', 'rotated']]);
    vi.restoreAllMocks();
  });

  it('hides the tail of a short secret, and refuses names that could forge an AAD', async () => {
    const connection = await created({ secrets: [{ secret_name: 'pin', value: 'abc12345' }] });
    expect(connection.secrets[0]?.last_four).toBe('****');
    for (const body of [{ secret_name: 'a|b', value: 'x' }, { secret_name: 'a', provider: 'b|1', value: 'x' }, { secret_name: 'a', value: '' }]) {
      expect(code(await send(routes.secret, { cookie, method: 'PUT', params: { id: connection.id }, body }))).toBe('422 invalid_request');
    }
  });
});

describe('capabilities', () => {
  it('accepts a type no connector registers, and grants nothing it was not told', async () => {
    const connection = await created();
    expect(connection).toMatchObject({ status: 'pending', program_id: null, capability_manifest: DISABLED_MANIFEST });
  });

  it('requires a program for arrivals, wrapped links and delivery webhooks, on create and on update', async () => {
    expect(code(await create({ capability_manifest: ORIGIN }))).toBe('422 program_required');
    expect(code(await create({ capability_manifest: { ...ORIGIN, supports_arrival_logging: false, supports_edge_wrap: true } }))).toBe('422 program_required');
    expect(code(await create({ connector_type: SENDGRID_CONNECTOR_TYPE }))).toBe('422 program_required');
    const webhook = await created({ connector_type: SENDGRID_CONNECTOR_TYPE, program_id: await newProgram() });
    expect(code(await patch(webhook.id, { program_id: null }))).toBe('422 program_required');
    const plain = await created();
    expect(code(await patch(plain.id, { capability_manifest: ORIGIN }))).toBe('422 program_required');
    expect(code(await create({ program_id: h.b.programId }))).toBe('422 unknown_program');
  });

  it('requires a program for a manifest that locks one to M0, on create and on update', async () => {
    const minors = { ...DISABLED_MANIFEST, ...MINORS };
    expect(code(await create({ capability_manifest: minors }))).toBe('422 program_required');
    const plain = await created();
    expect(code(await patch(plain.id, { capability_manifest: minors }))).toBe('422 program_required');
    const bound = await created({ program_id: await newProgram(), capability_manifest: minors });
    expect(code(await patch(bound.id, { program_id: null }))).toBe('422 program_required');
    expect([(await storedOf(plain.id)).manifest, (await storedOf(bound.id)).program_id]).toEqual([DISABLED_MANIFEST, bound.program_id]);
  });

  it('refuses a manifest that is not exactly the 16 fields', async () => {
    const { supports_opt_out: _, ...missing } = ORIGIN;
    for (const manifest of [missing, { ...ORIGIN, extra: true }, { ...ORIGIN, supports_opt_out: 'true' }]) {
      expect(code(await create({ program_id: h.a.programId, capability_manifest: manifest }))).toBe('422 invalid_request');
    }
  });

  it('matches the stages and the privacy mode of the program', async () => {
    const blind = await newProgram();
    await addStage(blind, { blind: true });
    expect(code(await create({ program_id: blind, capability_manifest: ORIGIN }))).toBe('409 decision_blindness_unsupported');
    await created({ program_id: blind, capability_manifest: { ...ORIGIN, supports_decision_blindness: true } });
    await created({ program_id: blind, connector_type: SENDGRID_CONNECTOR_TYPE }); // delivers counters, not stages

    const repeatable = await newProgram();
    await addStage(repeatable, { repeatable: true });
    expect(code(await create({ program_id: repeatable, capability_manifest: ORIGIN }))).toBe('409 repeat_conversions_unsupported');

    const minors = { ...ORIGIN, audience_age_policy: 'under_18_forced_m0' };
    expect(code(await create({ program_id: await newProgram({ privacy_mode: 'M1' }), capability_manifest: minors }))).toBe('409 under_18_requires_m0');
    await created({ program_id: await newProgram(), capability_manifest: minors });
  });

  it('shows a damaged stored manifest as an error, and lets it be disabled or repaired but not used', async () => {
    const id = uuidv7();
    await sqlAs(h.a.orgId, `insert into connection (org_id, id, program_id, connector_type, display_name, capability_manifest_json, status) values ($1, $2, null, 'metrics-api', 'Old', '{"supports_opt_out":"yes"}', 'pending')`, [h.a.orgId, id]);
    const read = await send(routes.read, { cookie, params: { id } });
    expect(ConnectionSettingsSchema.parse(read.body)).toMatchObject({ status: 'error', last_error_class: 'invalid_capability_manifest', capability_manifest: DISABLED_MANIFEST });
    expect(code(await patch(id, { status: 'active' }))).toBe('409 invalid_capability_manifest');
    expect(code(await patch(id, { status: 'disabled' }))).toBe('200 ok');
    expect((await patch(id, { status: 'active', capability_manifest: DISABLED_MANIFEST })).body).toMatchObject({ status: 'active', last_error_class: null });
  });
});

describe('capabilities of a registered connector', () => {
  const FORBIDDEN = '422 capability_widening_forbidden';
  const REGISTERED = {
    ...structuredClone(DISABLED_MANIFEST), supports_arrival_logging: true, supports_opt_out: true, supports_erasure_webhook: true,
    audience_age_policy: 'mixed_or_unknown' as const, data_provenance_class: 'origin_measured' as const,
    required_retention_rules: [{ object_class: 'subject_linkage', anchor: 'program_end_plus_24m' as const }],
  };
  const NARROWED = { ...REGISTERED, supports_opt_out: false, audience_age_policy: 'under_18_forced_m0' };
  const WIDENED: [string, Record<string, unknown>][] = [
    ['switches a capability on', { supports_repeat_conversions: true }],
    ['switches one on and another off', { supports_multi_touch: true, supports_opt_out: false }],
    ['loosens the age policy', { audience_age_policy: 'adult_18_plus' }],
    ['changes the provenance class', { data_provenance_class: 'first_party' }],
    ['claims a provider-only provenance class', { data_provenance_class: 'linkedin_api' }],
    ['clears the retention rules', { required_retention_rules: [] }],
    ['alters a retention rule', { required_retention_rules: [{ object_class: 'subject_linkage', max_age_days: 3650 }] }],
  ];

  let previous: RouteHarness['deps']['connectors'];
  let program_id: string;
  beforeAll(async () => {
    previous = h.deps.connectors;
    h.deps.connectors = createConnectorRegistry([defineConnector({ connectorType: 'synthetic-origin', manifest: REGISTERED })]);
    program_id = await newProgram();
  });
  afterAll(() => { h.deps.connectors = previous; });

  const origin = (body: Record<string, unknown> = {}) => ({ connector_type: 'synthetic-origin', program_id, ...body });
  /** A row from before the limit existed. */
  async function legacy(manifest: unknown, status = 'pending'): Promise<string> {
    const id = uuidv7();
    await sqlAs(h.a.orgId, `insert into connection (org_id, id, program_id, connector_type, display_name, capability_manifest_json, status) values ($1, $2, $3, 'synthetic-origin', 'Old', $4, $5)`,
      [h.a.orgId, id, program_id, JSON.stringify(manifest), status]);
    return id;
  }

  it('are the default on create', async () => {
    const { id, capability_manifest } = await created(origin());
    expect(capability_manifest).toEqual(REGISTERED);
    expect((await storedOf(id)).manifest).toEqual(REGISTERED);
  });

  it.each(WIDENED)('refuse a manifest that %s, on create and on update, and write nothing', async (_name, change) => {
    const { id } = await created(origin());
    const before = [await storedOf(id), await totals()];
    const capability_manifest = { ...REGISTERED, ...change };
    const refused = await create(origin({ capability_manifest, secrets: [{ secret_name: 'k', value: canary() }] }));
    expect(code(refused)).toBe(FORBIDDEN);
    expect(code(await patch(id, { capability_manifest }))).toBe(FORBIDDEN);
    expect(code(await patch(id, { capability_manifest, status: 'disabled' }))).toBe(FORBIDDEN);
    expect([await storedOf(id), await totals()]).toEqual(before);
    for (const field of Object.keys(change)) expect(JSON.stringify(refused.body)).not.toContain(field);
  });

  it('can be given up on create and on update, and taken back up to the declaration', async () => {
    expect((await created(origin({ capability_manifest: NARROWED }))).capability_manifest).toEqual(NARROWED);
    const { id } = await created(origin());
    for (const capability_manifest of [NARROWED, REGISTERED]) {
      expect(code(await patch(id, { capability_manifest }))).toBe('200 ok');
      expect((await storedOf(id)).manifest).toEqual(capability_manifest);
    }
  });

  it('still have to fit the program', async () => {
    const blind = await newProgram();
    await addStage(blind, { blind: true });
    expect(code(await create(origin({ program_id: blind })))).toBe('409 decision_blindness_unsupported');
    expect(code(await create(origin({ program_id: null, capability_manifest: NARROWED })))).toBe('422 program_required');
  });

  it('keep an older connection with a wider manifest from being used until it is repaired', async () => {
    const wide = { ...REGISTERED, supports_repeat_conversions: true, required_retention_rules: [] };
    const elsewhere = await newProgram();
    for (const repaired of [REGISTERED, NARROWED]) {
      const id = await legacy(wide);
      const before = [await storedOf(id), await totals()];
      for (const body of [{ status: 'active' }, { program_id: elsewhere }, { program_id: elsewhere, status: 'disabled' }, { display_name: 'New' }]) {
        expect(code(await patch(id, body)), JSON.stringify(body)).toBe(FORBIDDEN);
      }
      expect([await storedOf(id), await totals()]).toEqual(before);

      expect(code(await patch(id, { status: 'disabled' }))).toBe('200 ok');
      expect(code(await patch(id, { status: 'active' }))).toBe(FORBIDDEN);
      expect(code(await patch(id, { status: 'active', program_id: elsewhere, capability_manifest: repaired }))).toBe('200 ok');
      expect(await storedOf(id)).toMatchObject({ status: 'active', program_id: elsewhere, manifest: repaired });
      expect(code(await patch(id, { display_name: 'New' }))).toBe('200 ok');
    }
  });

  it('repair a damaged manifest, but not with a wider one', async () => {
    const id = await legacy({ supports_opt_out: 'yes' }, 'active');
    expect(code(await patch(id, { status: 'active' }))).toBe('409 invalid_capability_manifest');
    expect(code(await patch(id, { status: 'disabled' }))).toBe('200 ok');
    expect(code(await patch(id, { status: 'active', capability_manifest: { ...REGISTERED, supports_edge_wrap: true } }))).toBe(FORBIDDEN);
    expect(code(await patch(id, { status: 'active', capability_manifest: REGISTERED }))).toBe('200 ok');
    expect(await storedOf(id)).toMatchObject({ status: 'active', manifest: REGISTERED });
  });

  it('do not limit a type the registry does not know', async () => {
    const free = { ...REGISTERED, supports_repeat_conversions: true, audience_age_policy: 'adult_18_plus', data_provenance_class: 'first_party', required_retention_rules: [] };
    const { id, capability_manifest } = await created({ program_id, capability_manifest: free });
    expect(capability_manifest).toEqual(free);
    expect(code(await patch(id, { capability_manifest: { ...free, supports_edge_wrap: true } }))).toBe('200 ok');
  });
});

describe('capabilities of a delivery webhook', () => {
  const FORBIDDEN = '422 capability_widening_forbidden';
  const OTHER: [string, Record<string, unknown>][] = [
    ['switches a capability on', { supports_multi_touch: true }],
    ['claims to report conversions', { data_provenance_class: 'origin_measured' }],
    ['loosens the age policy', { audience_age_policy: 'adult_18_plus' }],
    ['tightens the age policy', MINORS],
    ['adds a retention rule', { required_retention_rules: [{ object_class: 'lead', max_age_days: 90 }] }],
  ];
  let program_id: string;
  beforeAll(async () => { program_id = await newProgram(); });
  const webhook = (body: Record<string, unknown> = {}) => ({ connector_type: SENDGRID_CONNECTOR_TYPE, program_id, ...body });

  it('are all off, whether the manifest is left out or spelled out', async () => {
    for (const body of [webhook(), webhook({ capability_manifest: DISABLED_MANIFEST })]) {
      const { id } = await created(body);
      expect((await storedOf(id)).manifest).toEqual(DISABLED_MANIFEST);
      expect(code(await patch(id, { status: 'active', capability_manifest: DISABLED_MANIFEST }))).toBe('200 ok');
    }
  });

  it.each(OTHER)('refuse a manifest that %s, on create and on update, and write nothing', async (_name, change) => {
    const { id } = await created(webhook());
    const before = [await storedOf(id), await totals()];
    const capability_manifest = { ...DISABLED_MANIFEST, ...change };
    expect(code(await create(webhook({ capability_manifest })))).toBe(FORBIDDEN);
    expect(code(await patch(id, { capability_manifest }))).toBe(FORBIDDEN);
    expect([await storedOf(id), await totals()]).toEqual(before);
  });

  it('keep an older connection that claims more from being used until it is repaired', async () => {
    const id = uuidv7();
    await sqlAs(h.a.orgId, `insert into connection (org_id, id, program_id, connector_type, display_name, capability_manifest_json, status) values ($1, $2, $3, $4, 'Old', $5, 'active')`,
      [h.a.orgId, id, program_id, SENDGRID_CONNECTOR_TYPE, JSON.stringify(ORIGIN)]);
    expect(code(await patch(id, { display_name: 'New' }))).toBe(FORBIDDEN);
    expect(code(await patch(id, { status: 'disabled' }))).toBe('200 ok');
    expect(code(await patch(id, { status: 'active' }))).toBe(FORBIDDEN);
    expect(code(await patch(id, { status: 'active', capability_manifest: DISABLED_MANIFEST }))).toBe('200 ok');
  });
});

describe('configuration', () => {
  it('refuses private targets by literal and by DNS, and credentials in plain settings', async () => {
    h.dns.set('rebind.example.invalid', ['93.184.216.34', '169.254.169.254']);
    for (const base_url of ['https://127.0.0.1/', 'https://169.254.169.254/', 'https://rebind.example.invalid/']) {
      expect(code(await create({ config: { base_url } }))).toBe('422 url_not_allowed');
    }
    expect(code(await create({ config: { api_key: canary() } }))).toBe('422 config_contains_secret');
    const connection = await created({ config: { base_url: 'https://api.example.invalid/', page_size: 10 } });
    expect(code(await patch(connection.id, { config: { base_url: 'https://10.0.0.1/' } }))).toBe('422 url_not_allowed');
    expect(code(await patch(connection.id, { config: { page_size: null, region: 'eu' } }))).toBe('200 ok');
    expect(await sqlAs(h.a.orgId, 'select config_json from connection where id = $1', [connection.id])).toEqual([{ config_json: { base_url: 'https://api.example.invalid/', region: 'eu' } }]);
  });
});

describe('audit trail', () => {
  const entry = (action: string, reason: string | null, metadata: Record<string, unknown>, row_count: number | null = null) => ({ action, actor_user_id: h.a.userId, reason, row_count, metadata });
  const remove = (id: string) => send(routes.remove, { cookie, method: 'DELETE', params: { id } });

  it('records creation, every kind of edit and removal of a connection that never had a secret', async () => {
    const { id } = await created({ config: { region: 'eu', page_size: 10 } });
    const program_id = await newProgram();
    expect(code(await patch(id, { program_id, status: 'active', display_name: 'Other', capability_manifest: ORIGIN, config: { region: null, page_size: 20, base_url: 'https://api.example.invalid/', gone: null } }))).toBe('200 ok');
    expect((await remove(id)).status).toBe(204);
    expect(await trail(id)).toEqual([
      entry('connection.changed', 'created', { connector_type: 'metrics-api', program_id: null, status: 'pending', manifest_changed_keys: [], config_keys_set: ['page_size', 'region'], config_keys_removed: [], secret_count: 0 }),
      entry('connection.changed', 'updated', {
        changed_fields: ['program_id', 'display_name', 'status', 'capability_manifest', 'config'], connector_type: 'metrics-api',
        previous_program_id: null, program_id, previous_status: 'pending', status: 'active',
        manifest_changed_keys: ['data_provenance_class', 'supports_arrival_logging'], config_keys_set: ['base_url', 'page_size'], config_keys_removed: ['region'],
      }),
      entry('connection.deleted', null, { connector_type: 'metrics-api', program_id, deleted_secret_names: [] }, 0),
    ]);
  });

  it('names the capabilities a new connection was granted, and the secrets a removed one had', async () => {
    const program_id = await newProgram();
    const { id } = await created({ program_id, capability_manifest: ORIGIN, secrets: [{ secret_name: 'zeta', value: canary() }, { secret_name: 'alpha', value: canary() }] });
    expect((await remove(id)).status).toBe(204);
    const entries = await trail(id);
    expect(entries.map((row) => row.action)).toEqual(['connection.changed', 'secret.rotated', 'secret.rotated', 'connection.deleted']);
    expect(entries[0].metadata).toMatchObject({ manifest_changed_keys: ['data_provenance_class', 'supports_arrival_logging'], secret_count: 2 });
    expect(entries[3]).toEqual(entry('connection.deleted', null, { connector_type: 'metrics-api', program_id, deleted_secret_names: ['alpha', 'zeta'] }, 2));
  });

  it('never copies a display name or a configuration value, not even one that looks like an address', async () => {
    const [address, value] = ['someone@example.invalid', canary()];
    const { id } = await created({ display_name: address, config: { contact: address, region: value } });
    expect(code(await patch(id, { display_name: `Ask ${address}`, config: { contact: `${value} ${address}` } }))).toBe('200 ok');
    const entries = await trail(id);
    expect(entries.map((row) => row.reason)).toEqual(['created', 'updated']);
    expect(entries[1].metadata).toMatchObject({ changed_fields: ['display_name', 'config'], config_keys_set: ['contact'] });
    for (const text of ['@', value]) expect(JSON.stringify(entries)).not.toContain(text);
  });

  it('claims no change for values that stayed the same, but sees a damaged manifest replaced', async () => {
    const same = await created({ config: { filter: { a: 1, b: [2] } } });
    expect(code(await patch(same.id, { display_name: 'Metrics', capability_manifest: DISABLED_MANIFEST, config: { filter: { b: [2], a: 1 }, absent: null } }))).toBe('200 ok');
    expect((await trail(same.id))[1].metadata).toMatchObject({ changed_fields: [], manifest_changed_keys: [], config_keys_set: [], config_keys_removed: [] });
    await sqlAs(h.a.orgId, `update connection set capability_manifest_json = '{"supports_opt_out":"yes"}' where id = $1`, [same.id]);
    expect(code(await patch(same.id, { capability_manifest: DISABLED_MANIFEST }))).toBe('200 ok');
    expect((await trail(same.id))[2].metadata).toMatchObject({ changed_fields: ['capability_manifest'] });
  });

  it('leaves no entry for a change that was refused', async () => {
    const { id } = await created({ capability_manifest: CONVERSIONS });
    await createApiKey(h.db, h.deps.signingKeyring, { orgId: h.a.orgId, actorUserId: h.a.userId, scope: 'ingest', programId: null, connectorId: id, expiresAt: null });
    expect(code(await remove(id))).toBe('409 connection_in_use');
    expect(code(await patch(id, { capability_manifest: ORIGIN }))).toBe('422 program_required');
    expect(await trail(id)).toHaveLength(1);
  });
});

describe('connection test', () => {
  it('marks the test pending and queues exactly one tenant-prefixed job, without calling out', async () => {
    const { id } = await created();
    const run = () => send(routes.test, { cookie, method: 'POST', params: { id } });
    const first = await run();
    expect(first.status).toBe(202);
    expect(ConnectionSettingsSchema.parse(first.body).last_test_status).toBe('pending');
    expect((await run()).status).toBe(202);
    const jobs = await h.migrator.query(`select task_identifier, key from graphile_worker.jobs where key like $1`, [`%${id}`]);
    expect(jobs.rows).toEqual([{ task_identifier: 'connector.test_connection', key: `${h.a.orgId}:connector.test_connection:${id}` }]);
    const [payload] = (await h.migrator.query(`select payload from graphile_worker._private_jobs where key = $1`, [`${h.a.orgId}:connector.test_connection:${id}`])).rows;
    expect(payload).toEqual({ payload: { connection_id: id, org_id: h.a.orgId } });

    await sqlAs(h.a.orgId, `update connection set last_test_status = 'failed', last_test_at = now(), last_error_class = 'timeout' where id = $1`, [id]);
    expect((await send(routes.read, { cookie, params: { id } })).body).toMatchObject({ last_test_status: 'failed', last_error_class: 'timeout' });
  });
});

describe('removal and access', () => {
  it('deletes an unused connection with its secrets, but not one with keys or published links', async () => {
    const unused = await created({ secrets: [{ secret_name: 'k', value: canary() }] });
    const remove = (id: string) => send(routes.remove, { cookie, method: 'DELETE', params: { id } });
    expect((await remove(unused.id)).status).toBe(204);
    expect(code(await remove(unused.id))).toBe('404 not_found');
    const keyed = await created({ capability_manifest: CONVERSIONS });
    await createApiKey(h.db, h.deps.signingKeyring, { orgId: h.a.orgId, actorUserId: h.a.userId, scope: 'ingest', programId: null, connectorId: keyed.id, expiresAt: null });
    expect(code(await remove(keyed.id))).toBe('409 connection_in_use');

    // The seeded connection is what lets a direct placement exist; the rule fires at COMMIT.
    const manifest = JSON.stringify(ORIGIN);
    await sqlAs(h.a.orgId, 'update connection set capability_manifest_json = $1 where id = $2', [manifest, h.a.connectionId]);
    expect(code(await patch(h.a.connectionId, { status: 'disabled' }))).toBe('409 links_need_connection');
    expect(code(await remove(h.a.connectionId))).toBe('409 links_need_connection');
  });

  it('never shows or changes a connection of another tenant', async () => {
    const calls = [
      send(routes.read, { cookie, params: { id: h.b.connectionId } }), patch(h.b.connectionId, { display_name: 'x' }),
      send(routes.remove, { cookie, method: 'DELETE', params: { id: h.b.connectionId } }), send(routes.test, { cookie, method: 'POST', params: { id: h.b.connectionId } }),
      send(routes.secret, { cookie, method: 'PUT', params: { id: h.b.connectionId }, body: { secret_name: 'k', value: 'x' } }),
    ];
    for (const call of calls) expect(code(await call)).toBe('404 not_found');
    const listed = ConnectionListSchema.parse((await send(routes.list, { cookie })).body);
    expect(listed.items.map((item) => item.id)).not.toContain(h.b.connectionId);
  });

  it('needs owner or admin, and a fresh sign-in for every change', async () => {
    const { id } = await created();
    const stale = await h.cookieFor(h.a.userId, 301);
    const mutations = (as: string) => [
      send(routes.create, { cookie: as, body: { connector_type: 'x', display_name: 'X', stepUp: true } }),
      send(routes.patch, { cookie: as, method: 'PATCH', params: { id }, body: { display_name: 'X' } }),
      send(routes.secret, { cookie: as, method: 'PUT', params: { id }, body: { secret_name: 'k', value: 'x' } }),
      send(routes.remove, { cookie: as, method: 'DELETE', params: { id } }),
    ];
    for (const call of mutations(stale)) expect(code(await call)).toBe('403 step_up_required');
    const marketer = await h.createUser();
    await h.setRoles(h.a, marketer, { member: 'marketer' });
    const other = await h.cookieFor(marketer);
    for (const call of [...mutations(other), send(routes.list, { cookie: other }), send(routes.test, { cookie: other, method: 'POST', params: { id } })]) {
      expect(code(await call)).toBe('403 forbidden');
    }
  });
});
