import { randomUUID } from 'node:crypto';
import { DISABLED_MANIFEST, webhookGenericConnector } from '@waggle/connector-sdk';
import { PROGRAM_STATES, ROLES } from '@waggle/contracts/enums';
import {
  EdgeBindingKvValueSchema, EdgeHostKvValueSchema, kvBindingKey, kvHostKey, kvProgramStateKey, ProgramStateKvValueSchema, shouldWriteKv,
} from '@waggle/contracts/kv';
import type { EdgePublisherPort } from '@waggle/contracts/ports';
import { createEdgePublisherPort, EdgePublishError } from '@waggle/edge-client';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WRITE_ROLES } from '../../../programs/_shared/access';
import { call, type CallOptions, createHarness, type Harness, idOf, type TenantName, TENANTS } from '../../../programs/_shared/testing';
import { createProgramHandlers } from '../../../programs/handlers';
import { createLinkHandlers } from '../../handlers';
import { addDestination, addHost, bindingsOf, EACH_TENANT, linkBody, ORIGIN, otherTenant, overlapping, PREFIX, snapshot, target } from '../../testing';
import { createPublishHandler } from './handlers';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const orgOf = (tenant: TenantName) => TENANTS[tenant].org_id;
const slugOf = (tenant: TenantName) => TENANTS[tenant].tables.find(({ table }) => table === 'organization')?.rows[0]?.slug as string;
const run = (tenant: TenantName, text: string, values: unknown[] = []) => harness.sql(orgOf(tenant), text, values);
const as = (tenant: TenantName) => ({ caller: { tenant, role: 'marketer' as const } });

// --- The edge, as this test sees it

interface Edge {
  port: EdgePublisherPort;
  kv: Map<string, unknown>;
  /** Every key in the order in which the handler asked for it, written or not. */
  calls: string[];
}

/** Parses what it gets with the contracts and follows the version rule. `before` runs while a write is under way. */
function createEdge(before: (key: string) => Promise<void> = async () => {}): Edge {
  const kv = new Map<string, unknown>();
  const calls: string[] = [];
  const store = async (key: string, value: { v: number }) => {
    calls.push(key);
    await before(key);
    const written = shouldWriteKv(kv.get(key) as { v: number } | undefined, value);
    if (written) kv.set(key, value);
    return { written };
  };
  const port: EdgePublisherPort = {
    publishHostMapping: async (hostname, host) => store(kvHostKey(hostname), EdgeHostKvValueSchema.parse(host)),
    publishBinding: async (binding, hostId, code) => store(kvBindingKey(hostId, code), EdgeBindingKvValueSchema.parse(binding)),
    publishProgramState: async (programId, state) => store(kvProgramStateKey(programId), ProgramStateKvValueSchema.parse(state)),
  };
  return { port, kv, calls };
}

/** Sends a POST like a browser does; `call` alone sends a GET when there is no body. */
function publish(id: string, edge: { port: EdgePublisherPort }, options: CallOptions, init: RequestInit & { duplex?: 'half' } = {}) {
  const handler = createPublishHandler({ ...harness.deps, edgePublisher: edge.port });
  const post: typeof handler = (request, context) => {
    const headers = new Headers(request.headers);
    new Headers(init.headers).forEach((value, name) => headers.set(name, value));
    return handler(new Request(request, { method: 'POST', ...init, headers }), context);
  };
  return call(post, { ...options, id });
}

async function expectRefused(tenant: TenantName, id: string, status: number, code: string, body?: unknown) {
  const edge = createEdge();
  const response = await publish(id, edge, { ...as(tenant), body });
  expect(response).toMatchObject({ status, body: { error: { code } } });
  expect(edge.calls).toEqual([]);
  return response;
}

// --- Arranging links

interface Link {
  id: string;
  ref_code: string;
}
async function create(tenant: TenantName, overrides: Record<string, unknown> = {}): Promise<Link> {
  const { status, body } = await call(createLinkHandlers(harness.deps).collection.POST, { ...as(tenant), body: linkBody(tenant, overrides) });
  expect(status).toBe(201);
  return body;
}
const patch = (tenant: TenantName, id: string, body: Record<string, unknown>) => call(createLinkHandlers(harness.deps).item.PATCH, { ...as(tenant), id, body });
async function retire(tenant: TenantName, id: string) {
  expect((await call(createLinkHandlers(harness.deps).item.DELETE, { ...as(tenant), id })).status).toBe(204);
}

const allStates = <T>(value: T) => Object.fromEntries(PROGRAM_STATES.map((state) => [state, value]));
/** Stores a schedule past the API, like a row that is older than today's rules. */
const seedSchedule = (tenant: TenantName, id: string, schedule: unknown) =>
  run(tenant, 'update short_binding set schedule_json = $2 where placement_ref_id = $1', [id, JSON.stringify(schedule)]);
const seedPath = (tenant: TenantName, id: string, path_override: string | null, destination_id = idOf(tenant, 'destination')) =>
  seedSchedule(tenant, id, allStates({ destination_id, path_override }));

interface DestinationSeed {
  base_url: string;
  prefixes: string[];
  arrival?: string;
  landing?: string;
}
async function seedDestination(tenant: TenantName, { base_url, prefixes, arrival, landing }: DestinationSeed): Promise<string> {
  const id = uuidv7();
  await run(tenant, `
    insert into destination (org_id, id, name, base_url, allowed_path_prefixes, is_conversion_endpoint, arrival_url_pattern, landing_url_pattern, approved_by)
    values ($1, $2, 'Synthetic origin', $3, $4, false, $5, $6, $7)`, [orgOf(tenant), id, base_url, prefixes, arrival ?? null, landing ?? null, idOf(tenant, 'auth.user')]);
  return id;
}

async function seedAlias(tenant: TenantName, id: string, hostId: string, code: string, status = 'active'): Promise<void> {
  await run(tenant, `
    insert into short_binding (id, host_id, code, code_kind, org_id, placement_ref_id, status, schedule_json, version)
    values ($1, $2, $3, 'alias', $4, $5, $6, $7, 4)`, [uuidv7(), hostId, code, orgOf(tenant), id, status, JSON.stringify(allStates(target(tenant)))]);
}

/** Switches a trigger off for one statement or more, to arrange what the database itself refuses. */
async function withoutTrigger<T>(tenant: TenantName, table: string, trigger: string, arrange: () => Promise<T>): Promise<T> {
  await run(tenant, `alter table ${table} disable trigger ${trigger}`);
  try {
    return await arrange();
  } finally {
    await run(tenant, `alter table ${table} enable trigger ${trigger}`);
  }
}

const EDGE_ONLY = { ...DISABLED_MANIFEST, supports_edge_wrap: true };
const ARRIVALS_ONLY = { ...DISABLED_MANIFEST, supports_arrival_logging: true };
const BOTH = { ...DISABLED_MANIFEST, supports_edge_wrap: true, supports_arrival_logging: true };

/** Gives the tenant's only connection another manifest while `work` runs. */
async function withManifest<T>(tenant: TenantName, manifest: object, work: () => Promise<T>): Promise<T> {
  const connection = idOf(tenant, 'connection');
  const set = (json: string) => withoutTrigger(tenant, 'connection', 'enforce_published_form_on_connection', () =>
    run(tenant, 'update connection set capability_manifest_json = $2 where id = $1', [connection, json]));
  const [row] = await run(tenant, 'select capability_manifest_json as manifest from connection where id = $1', [connection]);
  await set(JSON.stringify(manifest));
  try {
    return await work();
  } finally {
    await set(JSON.stringify(row?.manifest));
  }
}

// --- What is written

describe.each(EACH_TENANT)('$tenant: publishing a wrapped link', ({ tenant }) => {
  const hostId = idOf(tenant, 'host');
  const stateKey = kvProgramStateKey(idOf(tenant, 'program'));
  const hostKey = kvHostKey(TENANTS[tenant].tables.find(({ table }) => table === 'host')?.rows[0]?.hostname as string);
  const url = `${ORIGIN}${PREFIX[tenant]}`;

  it('writes the binding, its host and the program state, and nothing to the database', async () => {
    const link = await create(tenant, { is_nurture: true, schedule_json: { open: target(tenant, `${PREFIX[tenant]}/launch?source=print`) } });
    // The edge follows the version of the binding. The one of the placement also counts edits that no visitor sees.
    await run(tenant, 'update short_binding set version = 5 where placement_ref_id = $1', [link.id]);
    await run(tenant, 'update placement_ref set version = 9 where id = $1', [link.id]);
    const before = await snapshot(harness, tenant);
    const edge = createEdge();
    const started = Date.now();
    const { status, body, headers } = await publish(link.id, edge, as(tenant));

    const bindingKey = kvBindingKey(hostId, link.ref_code);
    expect([status, body.error]).toEqual([200, undefined]);
    expect(headers.get('cache-control')).toBe('no-store');
    expect(edge.calls).toEqual([stateKey, hostKey, bindingKey]);
    expect(edge.kv.get(bindingKey)).toEqual({
      v: 5,
      org_id: orgOf(tenant),
      program_id: idOf(tenant, 'program'),
      placement_ref_id: link.id,
      ref_code: link.ref_code,
      is_nurture: true,
      status: 'active',
      retired_at: null,
      fallback_url: null,
      schedule: { ...allStates({ destination_url: url }), open: { destination_url: `${url}/launch?source=print` } },
    });
    const state = ProgramStateKvValueSchema.parse(edge.kv.get(stateKey));
    expect(state).toEqual({ v: state.v, state: 'open', fallback_url: null, updated_at: new Date(state.v).toISOString() });
    expect(Math.abs(state.v - started)).toBeLessThan(10_000);
    expect(edge.kv.get(hostKey)).toEqual({ v: state.v, host_id: hostId, org_id: orgOf(tenant), status: 'active' });

    const hostname = hostKey.slice(2);
    expect(body).toEqual({
      id: link.id,
      status: 'active',
      published_form: 'wrapped',
      bindings: [{ host_id: hostId, hostname, code: link.ref_code, code_kind: 'canonical', status: 'active', version: 5, written: true }],
      hosts: [{ host_id: hostId, hostname, written: true }],
      program_state: { state: 'open', written: true },
    });
    expect(await snapshot(harness, tenant)).toEqual(before);
  });

  it('says so when the edge already has this version', async () => {
    const link = await create(tenant);
    const edge = createEdge();
    await publish(link.id, edge, as(tenant));
    const entry = edge.kv.get(kvBindingKey(hostId, link.ref_code));
    const { status, body } = await publish(link.id, edge, { ...as(tenant), body: { fallback_url: url } });
    expect(status).toBe(200);
    expect(body.bindings).toMatchObject([{ version: 1, written: false }]);
    expect(edge.kv.get(kvBindingKey(hostId, link.ref_code))).toEqual(entry);
  });

  it('retires the entry after the link was retired', async () => {
    const link = await create(tenant);
    const edge = createEdge();
    await publish(link.id, edge, as(tenant));
    await retire(tenant, link.id);
    edge.calls.length = 0;
    const before = await snapshot(harness, tenant);
    const { status, body } = await publish(link.id, edge, as(tenant));

    const bindingKey = kvBindingKey(hostId, link.ref_code);
    const [placement] = await run(tenant, 'select retired_at from placement_ref where id = $1', [link.id]);
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: 'retired', bindings: [{ status: 'retired', version: 2, written: true }] });
    expect(edge.calls).toEqual([bindingKey, stateKey, hostKey]);
    expect(edge.kv.get(bindingKey)).toMatchObject({
      v: 2, status: 'retired', retired_at: (placement?.retired_at as Date).toISOString(),
      schedule: allStates({ destination_url: 'https://retired.invalid/' }),
    });
    expect(await snapshot(harness, tenant)).toEqual(before);
  });

  it('retires the entry even if schedule, destination, host and capabilities are all unusable', async () => {
    const host_id = await addHost(harness, tenant);
    const link = await create(tenant, { host_id });
    await seedSchedule(tenant, link.id, { open: 'broken' });
    await retire(tenant, link.id);
    // The strict URL check of the publisher refuses this host name, so no URL of the entry may be built from it.
    const hostname = `h${host_id}.localhost`;
    await run(tenant, `update host set status = 'retired', hostname = $2 where id = $1`, [host_id, hostname]);
    await run(tenant, `update destination set status = 'retired' where id = $1`, [idOf(tenant, 'destination')]);
    const { port, kv } = createCloudflare();
    const { status } = await withManifest(tenant, {}, () => publish(link.id, { port }, as(tenant)));
    await run(tenant, `update destination set status = 'active' where id = $1`, [idOf(tenant, 'destination')]);
    expect(status).toBe(200);
    const entry = (key: string) => JSON.parse(kv.get(key) ?? 'null') as unknown;
    expect(entry(kvBindingKey(host_id, link.ref_code))).toMatchObject({ v: 2, status: 'retired' });
    expect(entry(kvHostKey(hostname))).toMatchObject({ status: 'retired' });
  });

  it('sends every binding, the retired ones first and the active ones last', async () => {
    const shared = await addHost(harness, tenant, { shared: true });
    const link = await create(tenant);
    await seedAlias(tenant, link.id, shared, `${slugOf(tenant)}/launch`);
    await seedAlias(tenant, link.id, hostId, 'old-launch', 'retired');
    const edge = createEdge();
    expect((await publish(link.id, edge, as(tenant))).status).toBe(200);
    const aliasKey = kvBindingKey(shared, `${slugOf(tenant)}/launch`);
    const [oldKey, canonicalKey] = [kvBindingKey(hostId, 'old-launch'), kvBindingKey(hostId, link.ref_code)];
    const sharedKey = kvHostKey(`h${shared}.example.invalid`);
    expect(edge.calls).toEqual([oldKey, stateKey, hostKey, sharedKey, canonicalKey, aliasKey]);
    expect(edge.kv.get(sharedKey)).toMatchObject({ org_id: null });
    expect(edge.kv.get(aliasKey)).toMatchObject({ v: 4, status: 'active', ref_code: link.ref_code });
    expect(edge.kv.get(oldKey)).toMatchObject({ v: 4, status: 'retired', retired_at: null });
  });

  it('fits the real publisher', async () => {
    const { port, kv } = createCloudflare();
    const link = await create(tenant);
    const first = await publish(link.id, { port }, { ...as(tenant), body: { fallback_url: `${url}/closed` } });
    expect(first).toMatchObject({ status: 200, body: { bindings: [{ written: true }], hosts: [{ written: true }], program_state: { written: true } } });
    const entry = (key: string) => JSON.parse(kv.get(key) ?? 'null') as unknown;
    expect(EdgeBindingKvValueSchema.parse(entry(kvBindingKey(hostId, link.ref_code)))).toMatchObject({ v: 1, status: 'active', fallback_url: `${url}/closed` });
    expect(EdgeHostKvValueSchema.parse(entry(hostKey))).toMatchObject({ host_id: hostId });
    expect(ProgramStateKvValueSchema.parse(entry(stateKey))).toMatchObject({ state: 'open' });

    // Nothing has changed, so nothing is written again, although the clock has moved on.
    const second = await publish(link.id, { port }, as(tenant));
    expect(second).toMatchObject({ status: 200, body: { bindings: [{ written: false }], hosts: [{ written: false }], program_state: { written: false } } });

    await retire(tenant, link.id);
    expect((await publish(link.id, { port }, as(tenant))).body.bindings).toMatchObject([{ status: 'retired', written: true }]);
    expect(entry(kvBindingKey(hostId, link.ref_code))).toMatchObject({ v: 2, status: 'retired' });
  });
});

/** The real publisher in front of a Map. `beforePut` runs between its version check and its write. */
function createCloudflare(beforePut: (key: string) => Promise<void> = async () => {}) {
  const kv = new Map<string, string>();
  const env = { CLOUDFLARE_ACCOUNT_ID: randomUUID(), CLOUDFLARE_API_TOKEN: randomUUID(), CLOUDFLARE_KV_NAMESPACE_ID: randomUUID() };
  const port = createEdgePublisherPort({
    env,
    fetch: async (url, init) => {
      const key = decodeURIComponent(String(url).split('/').at(-1) ?? '');
      if (init?.method === 'PUT') {
        await beforePut(key);
        kv.set(key, String(init.body));
        return Response.json({ success: true });
      }
      const value = kv.get(key);
      return value === undefined ? new Response(null, { status: 404 }) : new Response(value);
    },
  });
  return { port, kv };
}

// --- Who may publish

describe.each(EACH_TENANT)('$tenant: access', ({ tenant }) => {
  it('is for the roles that may edit links', async () => {
    const link = await create(tenant);
    for (const role of [...ROLES, null]) {
      const edge = createEdge();
      const { status, body } = await publish(link.id, edge, { caller: { tenant, role } });
      const isAllowed = role !== null && WRITE_ROLES.includes(role);
      expect([role, status, body.error?.code]).toEqual([role, isAllowed ? 200 : 403, isAllowed ? undefined : 'forbidden']);
      expect(edge.calls.length > 0).toBe(isAllowed);
    }
  });

  it('needs a session', async () => {
    const edge = createEdge();
    expect(await publish(idOf(tenant, 'placement_ref'), edge, { caller: null })).toMatchObject({ status: 401, body: { error: { code: 'unauthorized' } } });
    expect(edge.calls).toEqual([]);
  });

  it('does not tell whether a link exists in another organization', async () => {
    const other = otherTenant(tenant);
    const edge = createEdge();
    const foreignId = idOf(other, 'placement_ref');
    const outsider = { caller: { tenant, role: 'owner' as const }, orgId: orgOf(other) };
    const [existing, missing] = [await publish(foreignId, edge, outsider), await publish(uuidv7(), edge, outsider)];
    expect(existing.status).toBe(403);
    expect([missing.status, missing.body]).toEqual([existing.status, existing.body]);

    const [foreign, absent, malformed] = [foreignId, uuidv7(), 'none'].map((id) => publish(id, edge, as(tenant)));
    const answer = await foreign;
    expect(answer?.status).toBe(404);
    for (const same of [await absent, await malformed]) expect([same?.status, same?.body]).toEqual([answer?.status, answer?.body]);
    expect(edge.calls).toEqual([]);
  });

  it('ends when the organization is suspended', async () => {
    const link = await create(tenant);
    await run(tenant, `update organization set status = 'suspended' where id = $1`, [orgOf(tenant)]);
    try {
      await expectRefused(tenant, link.id, 403, 'forbidden');
      await retire(tenant, link.id);
      await expectRefused(tenant, link.id, 403, 'forbidden');
    } finally {
      await run(tenant, `update organization set status = 'active' where id = $1`, [orgOf(tenant)]);
    }
  });
});

describe('the request', () => {
  it.each(['cross-site', 'same-site'])('is refused before anything else when it comes from elsewhere: %s', async (site) => {
    const edge = createEdge();
    for (const caller of [as('hive').caller, null]) {
      const response = await publish(idOf('hive', 'placement_ref'), edge, { caller }, { headers: { 'sec-fetch-site': site } });
      expect(response).toMatchObject({ status: 403, body: { error: { code: 'cross_site_request' } } });
    }
    expect(edge.calls).toEqual([]);
  });

  it.each(['same-origin', 'none'])('is accepted from the app itself and from the address bar: %s', async (site) => {
    expect((await publish(idOf('hive', 'placement_ref'), createEdge(), as('hive'), { headers: { 'sec-fetch-site': site } })).status).toBe(200);
  });

  it('may have an empty body, also as the empty stream that Next.js makes of it', async () => {
    const empty = () => new ReadableStream({ start: (controller) => controller.close() });
    for (const init of [{ body: '' }, { body: empty(), duplex: 'half' as const }]) {
      expect((await publish(idOf('hive', 'placement_ref'), createEdge(), as('hive'), init)).status).toBe(200);
    }
  });

  it.each<[number, string, string, string]>([
    [415, 'unsupported_media_type', 'text/plain', '{}'],
    [400, 'invalid_json', 'application/json', '{'],
    [400, 'invalid_request', 'application/json', '{"fallback":null}'],
    [400, 'invalid_request', 'application/json', '{"fallback_url":1}'],
    [413, 'payload_too_large', 'application/json', JSON.stringify({ fallback_url: 'x'.repeat(200_000) })],
  ])('is answered with %i %s for a bad body', async (status, code, type, body) => {
    const edge = createEdge();
    const response = await publish(idOf('hive', 'placement_ref'), edge, as('hive'), { body, headers: { 'content-type': type } });
    expect(response).toMatchObject({ status, body: { error: { code } } });
    expect(edge.calls).toEqual([]);
  });
});

// --- What a link needs

describe.each(EACH_TENANT)('$tenant: the published form', ({ tenant }) => {
  it.each<[string, object, Record<'wrapped' | 'direct' | 'both', string | null>]>([
    ['both capabilities', BOTH, { wrapped: null, direct: null, both: null }],
    ['neither', DISABLED_MANIFEST, { wrapped: 'edge_wrap_unsupported', direct: 'arrival_logging_unsupported', both: 'edge_wrap_unsupported' }],
    ['a manifest that is not complete', { supports_edge_wrap: true, supports_arrival_logging: true }, {
      wrapped: 'edge_wrap_unsupported', direct: 'arrival_logging_unsupported', both: 'edge_wrap_unsupported',
    }],
    ['edge wrap only', EDGE_ONLY, { wrapped: null, direct: 'arrival_logging_unsupported', both: 'arrival_logging_unsupported' }],
    ['arrival logging only', ARRIVALS_ONLY, { wrapped: 'edge_wrap_unsupported', direct: null, both: 'edge_wrap_unsupported' }],
    ['the manifest of the generic webhook', webhookGenericConnector.manifest, {
      wrapped: null, direct: 'arrival_logging_unsupported', both: 'arrival_logging_unsupported',
    }],
  ])('is checked against a connection with %s', async (_, manifest, expected) => {
    const forms = Object.entries(expected);
    const links = await withManifest(tenant, BOTH, () => Promise.all(forms.map(([published_form]) => create(tenant, { published_form }))));
    await withManifest(tenant, manifest, async () => {
      for (const [index, [published_form, code]] of forms.entries()) {
        const id = links[index]?.id ?? '';
        if (code !== null) await expectRefused(tenant, id, 422, code);
        else expect(await publish(id, createEdge(), as(tenant))).toMatchObject({ status: 200, body: { published_form } });
      }
    });
    // The database would refuse to change a program whose direct links lost their promise.
    await Promise.all(links.map(({ id }) => retire(tenant, id)));
  });

  it('writes nothing for a direct link, and retires the short link it used to have', async () => {
    await withManifest(tenant, BOTH, async () => {
      const link = await create(tenant, { published_form: 'direct' });
      const edge = createEdge();
      expect(await publish(link.id, edge, as(tenant))).toMatchObject({
        status: 200, body: { id: link.id, status: 'active', published_form: 'direct', bindings: [], hosts: [], program_state: null },
      });
      expect(edge.calls).toEqual([]);

      const former = await create(tenant, { published_form: 'both' });
      expect((await patch(tenant, former.id, { published_form: 'direct' })).status).toBe(200);
      expect(await publish(former.id, edge, as(tenant))).toMatchObject({
        status: 200, body: { status: 'active', bindings: [{ status: 'retired', version: 2, written: true }] },
      });
      expect(edge.kv.get(kvBindingKey(idOf(tenant, 'host'), former.ref_code))).toMatchObject({ v: 2, status: 'retired', retired_at: null });
      await Promise.all([link, former].map(({ id }) => retire(tenant, id)));
    });
  });

  it('needs an active binding for a wrapped link', async () => {
    const link = await create(tenant);
    await withoutTrigger(tenant, 'short_binding', 'enforce_published_form', () =>
      run(tenant, `update short_binding set status = 'retired' where placement_ref_id = $1`, [link.id]));
    await expectRefused(tenant, link.id, 422, 'binding_required');
  });

  it.each(['pending', 'retired'])('needs a host that is not %s', async (status) => {
    const host_id = await addHost(harness, tenant);
    const link = await create(tenant, { host_id });
    await run(tenant, 'update host set status = $2 where id = $1', [host_id, status]);
    await expectRefused(tenant, link.id, 422, 'host_unavailable');
  });
});

describe.each(EACH_TENANT)('$tenant: the schedule', ({ tenant }) => {
  it('needs destinations that are still active', async () => {
    const destinationId = await addDestination(harness, tenant);
    const link = await create(tenant, { schedule_json: { open: target(tenant), closed: { destination_id: destinationId, path_override: '/other' } } });
    expect((await publish(link.id, createEdge(), as(tenant))).status).toBe(200);
    await run(tenant, `update destination set status = 'retired' where id = $1`, [destinationId]);
    await expectRefused(tenant, link.id, 422, 'destination_unavailable');
    await seedPath(tenant, link.id, '/other', idOf(otherTenant(tenant), 'destination'));
    await expectRefused(tenant, link.id, 422, 'destination_unavailable');
  });

  it('is refused when the stored one is incomplete', async () => {
    const link = await create(tenant);
    for (const schedule of [{}, { open: target(tenant) }, allStates({ destination_url: ORIGIN })]) {
      await seedSchedule(tenant, link.id, schedule);
      await expectRefused(tenant, link.id, 422, 'schedule_incomplete');
    }
  });

  it.each(['?next=/r/x', '?%6eext=/r/x', '?next'])('is refused when a stored path would forward: %s', async (query) => {
    const link = await create(tenant);
    await seedSchedule(tenant, link.id, { ...allStates(target(tenant)), post_event: target(tenant, `${PREFIX[tenant]}${query}`) });
    await expectRefused(tenant, link.id, 422, 'unsafe_destination_url');
  });

  it('never leads to the arrival route, on any destination of the same origin', async () => {
    const base_url = `https://arrivals-${uuidv7()}.example.invalid`;
    const link = await create(tenant);
    const own = await seedDestination(tenant, { base_url, prefixes: ['/'], arrival: `${base_url}/r/{ref}` });
    const neighbour = await seedDestination(tenant, { base_url, prefixes: ['/'] });
    for (const destinationId of [own, neighbour]) {
      await seedPath(tenant, link.id, '/r/7K3QXMT', destinationId);
      await expectRefused(tenant, link.id, 422, 'path_not_allowed');
      await seedPath(tenant, link.id, '/resources', destinationId);
      const edge = createEdge();
      expect((await publish(link.id, edge, as(tenant))).status).toBe(200);
      expect(edge.kv.get(kvBindingKey(idOf(tenant, 'host'), link.ref_code))).toMatchObject({ schedule: { open: { destination_url: `${base_url}/resources` } } });
    }
  });

  it('checks the destination itself when no path is stored', async () => {
    const link = await create(tenant);
    const publishTo = async (destination: DestinationSeed) => {
      await seedPath(tenant, link.id, null, await seedDestination(tenant, destination));
      return publish(link.id, createEdge(), as(tenant));
    };
    const base_url = 'https://landing.example.invalid';
    const refusal = (code: string) => ({ status: 422, body: { error: { code } } });
    expect((await publishTo({ base_url, prefixes: [], landing: `${base_url}/welcome` })).status).toBe(200);
    const unsafe = refusal('unsafe_destination_url');
    expect(await publishTo({ base_url, prefixes: [], landing: `${base_url}/welcome?next=/r/x` })).toMatchObject(unsafe);
    expect(await publishTo({ base_url, prefixes: [], landing: 'http://landing.example.invalid/' })).toMatchObject(unsafe);
    expect(await publishTo({ base_url: 'https://10.0.0.1', prefixes: [] })).toMatchObject(unsafe);
    expect(await publishTo({ base_url: `${base_url}/?next=/r/x`, prefixes: [] })).toMatchObject(unsafe);
    expect(await publishTo({ base_url, prefixes: ['/apply'], landing: `${base_url}/welcome` })).toMatchObject(refusal('path_not_allowed'));
  });
});

describe.each(EACH_TENANT)('$tenant: the fallback', ({ tenant }) => {
  it('goes into every binding of the link, also once it is retired', async () => {
    const link = await create(tenant);
    await seedAlias(tenant, link.id, idOf(tenant, 'host'), `alias-${link.ref_code.toLowerCase()}`);
    const fallback_url = `${ORIGIN}${PREFIX[tenant]}/closed`;
    const edge = createEdge();
    await publish(link.id, edge, { ...as(tenant), body: { fallback_url } });
    const bindings = () => [...edge.kv].filter(([key]) => key.startsWith('b:')).map(([, value]) => value);
    expect(bindings()).toMatchObject([{ fallback_url }, { fallback_url }]);
    expect(edge.kv.get(kvProgramStateKey(idOf(tenant, 'program')))).toMatchObject({ fallback_url: null });

    await retire(tenant, link.id);
    await publish(link.id, edge, { ...as(tenant), body: { fallback_url } });
    expect(bindings()).toMatchObject([{ status: 'retired', fallback_url }, { status: 'retired', fallback_url }]);
  });

  it.each([
    ['unsafe_destination_url', 'http://origin.example.invalid/'], ['unsafe_destination_url', `${ORIGIN}${PREFIX[tenant]}?next=x`],
    ['path_not_allowed', `${ORIGIN}/admin`], ['path_not_allowed', 'https://elsewhere.example.invalid/'],
  ])('is refused as %s: %s', async (code, fallback_url) => {
    const link = await create(tenant);
    const { body } = await expectRefused(tenant, link.id, 422, code, { fallback_url });
    expect(JSON.stringify(body)).not.toContain('example.invalid');
    await retire(tenant, link.id);
    await expectRefused(tenant, link.id, 422, code, { fallback_url });
  });
});

// --- Codes and hosts

describe.each(EACH_TENANT)('$tenant: codes', ({ tenant }) => {
  it('may be plain on a host of its own, and need the slug on a shared one', async () => {
    const shared = await addHost(harness, tenant, { shared: true });
    const link = await create(tenant);
    await seedAlias(tenant, link.id, idOf(tenant, 'host'), 'open-day');
    await seedAlias(tenant, link.id, shared, `${slugOf(tenant)}/open-day`);
    const edge = createEdge();
    expect((await publish(link.id, edge, as(tenant))).status).toBe(200);
    expect(edge.calls).toEqual(expect.arrayContaining([kvBindingKey(idOf(tenant, 'host'), 'open-day'), kvBindingKey(shared, `${slugOf(tenant)}/open-day`)]));

    for (const code of ['open-day', `${slugOf(otherTenant(tenant))}/open-day`]) {
      const unprefixed = await create(tenant);
      await expect(seedAlias(tenant, unprefixed.id, shared, code)).rejects.toMatchObject({ constraint: 'short_binding_shared_alias_prefix' });
      await withoutTrigger(tenant, 'short_binding', 'enforce_short_binding_rules', () => seedAlias(tenant, unprefixed.id, shared, code));
      await expectRefused(tenant, unprefixed.id, 422, 'invalid_code');
    }
  });

  it('are not shared between two tenants of one host, and the refusal does not name the other one', async () => {
    const other = otherTenant(tenant);
    const host_id = await addHost(harness, tenant, { shared: true });
    await withManifest(tenant, BOTH, async () => {
      const link = await create(tenant, { published_form: 'direct' });
      const taken = await create(other, { host_id });
      await run(other, 'update placement_ref set ref_code = $2 where id = $1', [taken.id, link.ref_code]);
      await run(other, 'update short_binding set code = $2 where placement_ref_id = $1', [taken.id, link.ref_code]);
      const edge = createEdge();
      expect((await publish(taken.id, edge, as(other))).status).toBe(200);
      const entry = kvBindingKey(host_id, link.ref_code);
      expect(edge.kv.get(entry)).toMatchObject({ org_id: orgOf(other), placement_ref_id: taken.id });

      const refused = await patch(tenant, link.id, { published_form: 'both', host_id, schedule_json: { open: target(tenant) } });
      expect(refused).toMatchObject({ status: 409, body: { error: { code: 'code_unavailable', message: 'Code unavailable on this host' } } });
      for (const secret of [orgOf(other), slugOf(other), taken.id, link.ref_code]) expect(JSON.stringify(refused.body)).not.toContain(secret);

      // The link is still direct, so publishing it cannot touch the other tenant's entry.
      expect((await publish(link.id, edge, as(tenant))).status).toBe(200);
      expect(edge.kv.get(entry)).toMatchObject({ org_id: orgOf(other), placement_ref_id: taken.id });
      await retire(tenant, link.id);
    });
  });

  it('give the same answer when the collision only shows while publishing', async () => {
    const link = await create(tenant);
    const collision = Object.assign(new Error(`duplicate key (${link.ref_code})`), { code: '23505', constraint: 'uq_short_binding_host_code' });
    const edge = createEdge(() => Promise.reject(collision));
    const { status, body } = await publish(link.id, edge, as(tenant));
    expect([status, body]).toEqual([409, { error: { code: 'code_unavailable', message: 'Code unavailable on this host', request_id: null } }]);
  });

  it('keep the slug of their program', async () => {
    const link = await create(tenant);
    expect((await publish(link.id, createEdge(), as(tenant))).status).toBe(200);
    const { PATCH } = createProgramHandlers(harness.deps).item;
    const answer = await call(PATCH, { caller: { tenant, role: 'owner' }, id: idOf(tenant, 'program'), body: { slug: 'renamed' } });
    expect(answer).toMatchObject({ status: 409, body: { error: { code: 'program_slug_immutable' } } });
  });
});

// --- Changes and failures while publishing

describe.each(EACH_TENANT)('$tenant: while the edge is being written', ({ tenant }) => {
  const isBinding = (key: string) => key.startsWith('b:');
  /** Runs `change` during the first `times` writes of a binding. A database connection held open would block it. */
  const during = (times: number, change: () => Promise<unknown>) => async (key: string) => {
    if (isBinding(key) && times-- > 0) await change();
  };
  const edit = async (id: string, path: string) => {
    expect((await patch(tenant, id, { schedule_json: { open: target(tenant, `${PREFIX[tenant]}${path}`) } })).status).toBe(200);
  };

  it('an edit starts a second round, which publishes the new version', async () => {
    const link = await create(tenant);
    const edge = createEdge(during(1, () => edit(link.id, '/new')));
    const { status, body } = await publish(link.id, edge, as(tenant));
    expect(status).toBe(200);
    expect(body.bindings).toMatchObject([{ version: 2, written: true }]);
    const key = kvBindingKey(idOf(tenant, 'host'), link.ref_code);
    expect(edge.calls.filter(isBinding)).toEqual([key, key]);
    expect(edge.kv.get(key)).toMatchObject({ v: 2, schedule: { open: { destination_url: `${ORIGIN}${PREFIX[tenant]}/new` } } });
  });

  it('waits for an edit that has already begun', async () => {
    const link = await create(tenant);
    const responses = await overlapping(harness, tenant, { table: 'placement_ref', id: link.id }, [() => publish(link.id, createEdge(), as(tenant))]);
    expect(responses).toMatchObject([{ status: 200 }]);
  });

  it('a change of the program state starts a second round as well', async () => {
    const link = await create(tenant);
    const setState = (state: string) => run(tenant, 'update program set current_state = $2 where id = $1', [idOf(tenant, 'program'), state]);
    const edge = createEdge(during(1, () => setState('closed')));
    const { body } = await publish(link.id, edge, as(tenant));
    await setState('open');
    // The binding was written in the first round, and the answer still says so after the second.
    expect(body).toMatchObject({ program_state: { state: 'closed', written: true }, bindings: [{ version: 1, written: true }] });
    expect(edge.kv.get(kvProgramStateKey(idOf(tenant, 'program')))).toMatchObject({ state: 'closed' });
  });

  it('a retirement wins, even if the older entry is written after it', async () => {
    const link = await create(tenant);
    let isFirst = true;
    const cloudflare = createCloudflare(async (key) => {
      if (!isBinding(key) || !isFirst) return;
      isFirst = false;
      await retire(tenant, link.id);
      expect((await publish(link.id, cloudflare, as(tenant))).body.bindings).toMatchObject([{ status: 'retired', written: true }]);
    });
    const { status, body } = await publish(link.id, cloudflare, as(tenant));
    expect([status, body.status]).toEqual([200, 'retired']);
    expect(JSON.parse(cloudflare.kv.get(kvBindingKey(idOf(tenant, 'host'), link.ref_code)) ?? '')).toMatchObject({ v: 2, status: 'retired' });
  });

  it('gives up after three rounds', async () => {
    const link = await create(tenant);
    let edits = 0;
    const edge = createEdge(during(Infinity, () => edit(link.id, `/${++edits}`)));
    expect(await publish(link.id, edge, as(tenant))).toMatchObject({ status: 409, body: { error: { code: 'link_changed' } } });
    expect(edits).toBe(3);
  });

  it('an outage becomes 502, and any other failure 500, without details', async () => {
    const link = await create(tenant);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const before = await snapshot(harness, tenant);
    const publishWith = (error: Error) => publish(link.id, createEdge(() => Promise.reject(error)), as(tenant));
    const outage = await publishWith(new EdgePublishError('edge_unavailable'));
    expect([outage.status, outage.body]).toEqual([
      502, { error: { code: 'edge_unavailable', message: 'The edge could not be updated. Try again.', request_id: null } },
    ]);
    expect(await publishWith(new EdgePublishError('unsafe_url'))).toMatchObject({ status: 422, body: { error: { code: 'unsafe_url' } } });
    const failure = await publishWith(new Error(`synthetic ${link.ref_code}`));
    expect(failure).toMatchObject({ status: 500, body: { error: { code: 'internal_error' } } });
    expect(JSON.stringify([failure.body, log.mock.calls])).not.toContain(link.ref_code);
    log.mockRestore();
    expect(await snapshot(harness, tenant)).toEqual(before);
    // The versions have not moved, so a second attempt simply writes what is missing.
    const edge = createEdge();
    expect((await publish(link.id, edge, as(tenant))).body.bindings).toMatchObject([{ version: 1, written: true }]);
    expect(await bindingsOf(harness, tenant, link.id)).toMatchObject([{ version: 1 }]);
  });
});
