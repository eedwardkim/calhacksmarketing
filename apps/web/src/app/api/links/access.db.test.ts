import type { Role } from '@waggle/contracts/enums';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, type CallOptions, createHarness, type Harness, idOf, type TenantName, TENANTS } from '../programs/_shared/testing';
import { createLinkHandlers } from './handlers';
import { EACH_TENANT, linkBody, otherTenant, snapshot, target } from './testing';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

type Route = 'list' | 'create' | 'read' | 'edit' | 'retire' | 'promote';
const ROUTES: Route[] = ['list', 'create', 'read', 'edit', 'retire', 'promote'];
const WRITES: Route[] = ['create', 'edit', 'retire', 'promote'];
const UTM = { utm_source: 'forum', utm_medium: 'post' };

/** A request to `route` that would succeed for the tenant's owner, unless `options` changes it. */
function send(route: Route, tenant: TenantName, options: CallOptions = {}) {
  const { collection, item, promoteUtm } = createLinkHandlers(harness.deps);
  const id = idOf(tenant, 'placement_ref');
  const base = { caller: { tenant, role: 'owner' as const } };
  switch (route) {
    case 'list': return call(collection.GET, { ...base, query: { program_id: idOf(tenant, 'program') }, ...options });
    case 'create': return call(collection.POST, { ...base, body: linkBody(tenant), ...options });
    case 'read': return call(item.GET, { ...base, id, ...options });
    case 'edit': return call(item.PATCH, { ...base, id, body: { label: 'Renamed' }, ...options });
    case 'retire': return call(item.DELETE, { ...base, id, ...options });
    case 'promote': return call(promoteUtm.POST, { ...base, body: linkBody(tenant, UTM), ...options });
  }
}

/** Neither tenant's rows may change while `run` sends requests that have to fail. */
async function withoutEffect(run: () => Promise<void>) {
  const state = async () => ({ hive: await snapshot(harness, 'hive'), nonHive: await snapshot(harness, 'nonHive') });
  const before = await state();
  await run();
  expect(await state()).toEqual(before);
}

describe('who may use the link routes', () => {
  it.each(ROUTES)('%s: 401 without a session', async (route) => {
    await withoutEffect(async () => {
      expect(await send(route, 'hive', { caller: null })).toMatchObject({ status: 401, body: { error: { code: 'unauthorized' } } });
    });
  });

  it.each(ROUTES)('%s: 403 without a suitable role', async (route) => {
    const roles: (Role | null)[] = [null, 'reviewer', 'volunteer', 'partner', ...(WRITES.includes(route) ? (['analyst'] as const) : [])];
    await withoutEffect(async () => {
      for (const role of roles) {
        const response = await send(route, 'hive', { caller: { tenant: 'hive', role } });
        expect(response, String(role)).toMatchObject({ status: 403, body: { error: { code: 'forbidden' } } });
      }
    });
  });

  it.each(ROUTES)('%s: 403 in an organization the caller does not belong to, whether or not the item exists', async (route) => {
    const { org_id: orgId } = TENANTS.nonHive;
    const caller = { tenant: 'hive', role: 'owner' } as const;
    const absent = uuidv7();
    await withoutEffect(async () => {
      const existing = await send(route, 'nonHive', { caller, orgId });
      const missing = await send(route, 'nonHive', {
        caller, orgId, id: absent, query: { program_id: absent },
        ...(route === 'create' || route === 'promote' ? { body: linkBody('nonHive', { program_id: absent, ...(route === 'promote' ? UTM : {}) }) } : {}),
      });
      expect(existing.status).toBe(403);
      expect([missing.status, missing.body]).toEqual([existing.status, existing.body]);
    });
  });
});

describe.each(EACH_TENANT)("$tenant: another tenant's ids look exactly like ids that do not exist", ({ tenant }) => {
  const other = otherTenant(tenant);
  const foreign = {
    destination: idOf(other, 'destination'),
    host: idOf(other, 'host'),
    bucket: idOf(other, 'source_bucket'),
    angle: idOf(other, 'program_tag', { dimension: 'angle' }),
    format: idOf(other, 'program_tag', { dimension: 'format' }),
    parent: idOf(other, 'placement_ref'),
    program: idOf(other, 'program'),
  };

  async function expectIndistinguishable(route: Route, options: (id: string) => CallOptions, id: string, status: number) {
    await withoutEffect(async () => {
      const [refused, missing] = [await send(route, tenant, options(id)), await send(route, tenant, options(uuidv7()))];
      expect(refused.status).toBe(status);
      expect([refused.status, refused.body]).toEqual([missing.status, missing.body]);
      expect(JSON.stringify(refused.body)).not.toContain(id);
    });
  }

  const BODIES: [string, (id: string) => Record<string, unknown>, string][] = [
    ['destination_id', (destination_id) => ({ destination_id }), foreign.destination],
    ['a scheduled destination', (destination_id) => ({ schedule_json: { open: target(tenant), closed: { destination_id } } }), foreign.destination],
    ['host_id', (host_id) => ({ host_id }), foreign.host],
    ['source_bucket_id', (source_bucket_id) => ({ source_bucket_id }), foreign.bucket],
    ['angle_tag_id', (angle_tag_id) => ({ angle_tag_id }), foreign.angle],
    ['format_tag_id', (format_tag_id) => ({ format_tag_id }), foreign.format],
    ['parent_placement_id', (parent_placement_id) => ({ parent_placement_id }), foreign.parent],
  ];
  it.each(BODIES)('POST and promote-utm: %s', async (_, overrides, id) => {
    await expectIndistinguishable('create', (value) => ({ body: linkBody(tenant, overrides(value)) }), id, 422);
    await expectIndistinguishable('promote', (value) => ({ body: linkBody(tenant, { ...UTM, ...overrides(value) }) }), id, 422);
  });

  it('POST, promote-utm and the list: program_id', async () => {
    await expectIndistinguishable('create', (program_id) => ({ body: linkBody(tenant, { program_id }) }), foreign.program, 404);
    await expectIndistinguishable('promote', (program_id) => ({ body: linkBody(tenant, { ...UTM, program_id }) }), foreign.program, 404);
    await expectIndistinguishable('list', (program_id) => ({ query: { program_id } }), foreign.program, 404);
  });

  it('PATCH: destinations, tags and hosts', async () => {
    // Not the universal default of the fixture: that one refuses every tag.
    const { status, body } = await send('create', tenant);
    expect(status).toBe(201);
    const edit = (change: (value: string) => Record<string, unknown>) => (value: string) => ({ id: body.id, body: change(value) });
    const open = target(tenant);
    await expectIndistinguishable('edit', edit((destination_id) => ({ destination_id, schedule_json: { open } })), foreign.destination, 422);
    await expectIndistinguishable('edit', edit((destination_id) => ({ schedule_json: { open, closed: { destination_id } } })), foreign.destination, 422);
    await expectIndistinguishable('edit', edit((angle_tag_id) => ({ angle_tag_id })), foreign.angle, 422);
    await expectIndistinguishable('edit', edit((format_tag_id) => ({ format_tag_id })), foreign.format, 422);
    await expectIndistinguishable('edit', edit((host_id) => ({ host_id, schedule_json: { open } })), foreign.host, 409);
  });

  it.each(['read', 'edit', 'retire'] as const)('%s: the link itself', async (route) => {
    await expectIndistinguishable(route, (id) => ({ id }), foreign.parent, 404);
  });

  it('GET lists only the links of the requested program', async () => {
    const { status, body } = await send('list', tenant);
    expect(status).toBe(200);
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.items.every((item: { program_id: string }) => item.program_id === idOf(tenant, 'program'))).toBe(true);
    expect(JSON.stringify(body)).not.toContain(foreign.parent);
  });
});

it('refuses a host of another tenant when a direct link gets its first short link', async () => {
  const { body } = await send('create', 'hive', { body: linkBody('hive', { published_form: 'direct' }) });
  const attempt = (host_id: string) =>
    send('edit', 'hive', { id: body.id, body: { published_form: 'both', host_id, schedule_json: { open: target('hive') } } });
  await withoutEffect(async () => {
    const [foreign, missing] = [await attempt(idOf('nonHive', 'host')), await attempt(uuidv7())];
    expect(foreign.status).toBe(422);
    expect(foreign.body).toEqual(missing.body);
  });
});

describe("another tenant's ids in the fields that a direct link does not use", () => {
  const unused: [string, Record<string, unknown>][] = [
    ['host_id', { host_id: idOf('nonHive', 'host') }],
    ['a scheduled destination', { schedule_json: { open: { destination_id: idOf('nonHive', 'destination') } } }],
  ];
  const createDirect = (extra: Record<string, unknown>) =>
    send('create', 'hive', { body: linkBody('hive', { published_form: 'direct', host_id: undefined, schedule_json: undefined, ...extra }) });

  const missing: Record<string, Record<string, unknown>> = {
    host_id: { host_id: uuidv7() },
    'a scheduled destination': { schedule_json: { open: { destination_id: uuidv7() } } },
  };

  it.each(unused)('are refused like ids that do not exist: %s', async (name, extra) => {
    const { status, body } = await createDirect({});
    expect(status).toBe(201);
    await withoutEffect(async () => {
      const refused = await createDirect(extra);
      expect(refused.status).toBe(422);
      expect(refused.body).toEqual((await createDirect(missing[name] ?? {})).body);
      expect((await send('edit', 'hive', { id: body.id, body: extra })).body).toEqual(refused.body);
    });
  });

  it("of its own tenant are accepted, although a direct link stores neither", async () => {
    const { status, body } = await createDirect({ host_id: idOf('hive', 'host'), schedule_json: { open: target('hive') } });
    expect(status).toBe(201);
    expect(body.bindings).toEqual([]);
  });
});
