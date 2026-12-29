import type { Role } from '@waggle/contracts/enums';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EACH_TENANT, otherTenant } from '../links/testing';
import { call, type CallOptions, createHarness, type Harness, idOf, type TenantName, TENANTS } from '../programs/_shared/testing';
import { createCostHandlers } from './handlers';
import { costBody, costState } from './testing';

type Route = 'list' | 'create' | 'read' | 'withdraw';
const ROUTES: Route[] = ['list', 'create', 'read', 'withdraw'];
const WRITES: Route[] = ['create', 'withdraw'];
const SUCCESS: Record<Route, number> = { list: 200, create: 201, read: 200, withdraw: 204 };

let harness: Harness;
/** One active entry per tenant, new for every test. */
let entries: Record<TenantName, string>;
beforeAll(async () => {
  harness = await createHarness();
});
beforeEach(async () => {
  entries = { hive: await newEntry('hive'), nonHive: await newEntry('nonHive') };
});
afterAll(() => harness?.close());

async function newEntry(tenant: TenantName): Promise<string> {
  const { status, body } = await send('create', tenant);
  expect(status).toBe(201);
  return body.entry.id;
}

/** A request to `route` that succeeds for the tenant's owner, unless `options` changes it. */
function send(route: Route, tenant: TenantName, options: CallOptions = {}) {
  const { collection, item } = createCostHandlers(harness.deps);
  const base: CallOptions = { caller: { tenant, role: 'owner' } };
  switch (route) {
    case 'list': return call(collection.GET, { ...base, query: { program_id: idOf(tenant, 'program') }, ...options });
    case 'create': return call(collection.POST, { ...base, body: costBody(tenant, { drop_key: uuidv7() }), ...options });
    case 'read': return call(item.GET, { ...base, id: entries[tenant], ...options });
    case 'withdraw': return call(item.DELETE, { ...base, id: entries[tenant], ...options });
  }
}

async function withoutEffect(run: () => Promise<void>) {
  const state = async () => ({ hive: await costState(harness, 'hive'), nonHive: await costState(harness, 'nonHive') });
  const before = await state();
  await run();
  expect(await state()).toEqual(before);
}

describe.each(ROUTES)('%s', (route) => {
  it('answers 401 without a session', async () => {
    await withoutEffect(async () => {
      expect(await send(route, 'hive', { caller: null })).toMatchObject({ status: 401, body: { error: { code: 'unauthorized' } } });
    });
  });

  it('answers 403 without a suitable role', async () => {
    const roles: (Role | null)[] = [null, 'reviewer', 'volunteer', 'partner', ...(WRITES.includes(route) ? (['analyst', 'outreach'] as const) : [])];
    await withoutEffect(async () => {
      for (const role of roles) {
        const response = await send(route, 'hive', { caller: { tenant: 'hive', role } });
        expect(response, String(role)).toMatchObject({ status: 403, body: { error: { code: 'forbidden' } } });
      }
    });
  });

  it.each<Role>(['owner', 'admin', 'marketer', ...(WRITES.includes(route) ? [] : (['analyst'] as const))])('is open to %s', async (role) => {
    expect((await send(route, 'hive', { caller: { tenant: 'hive', role } })).status).toBe(SUCCESS[route]);
  });

  it('answers 403 in an organization the caller does not belong to, whether or not the item exists', async () => {
    const outsider: CallOptions = { caller: { tenant: 'hive', role: 'owner' }, orgId: TENANTS.nonHive.org_id };
    const absent = uuidv7();
    await withoutEffect(async () => {
      const existing = await send(route, 'nonHive', outsider);
      const missing = await send(route, 'nonHive', {
        ...outsider, id: absent, query: { program_id: absent }, ...(route === 'create' ? { body: costBody('nonHive', { program_id: absent }) } : {}),
      });
      expect(existing.status).toBe(403);
      expect([missing.status, missing.body]).toEqual([existing.status, existing.body]);
    });
  });

  it.each(EACH_TENANT)("answers 404 for another tenant's item just as for a missing one ($tenant)", async ({ tenant }) => {
    const other = otherTenant(tenant);
    const naming = (id: string, programId: string): CallOptions => ({
      id, query: { program_id: programId }, ...(route === 'create' ? { body: costBody(tenant, { program_id: programId }) } : {}),
    });
    await withoutEffect(async () => {
      const foreign = await send(route, tenant, naming(entries[other], idOf(other, 'program')));
      const missing = await send(route, tenant, naming(uuidv7(), uuidv7()));
      expect(foreign).toMatchObject({ status: 404, body: { error: { code: 'not_found' } } });
      expect(foreign.body).toEqual(missing.body);
    });
  });
});

describe('ids and queries that make no sense', () => {
  it.each(['read', 'withdraw'] as const)('%s: a malformed id is 404', async (route) => {
    expect((await send(route, 'hive', { id: 'not-an-id' })).status).toBe(404);
  });

  it.each([{}, { program_id: 'not-an-id' }, { program_id: idOf('hive', 'program'), status: 'deleted' }])('list: %j is 400', async (query) => {
    expect(await send('list', 'hive', { query: query as Record<string, string> })).toMatchObject({ status: 400, body: { error: { code: 'invalid_request' } } });
  });

  it('create: a cost cannot name its own id, status or organization', async () => {
    await withoutEffect(async () => {
      for (const extra of [{ id: uuidv7() }, { status: 'superseded' }, { org_id: TENANTS.nonHive.org_id }, { loaded_cents: 1 }]) {
        expect((await send('create', 'hive', { body: costBody('hive', { drop_key: uuidv7(), ...extra }) })).status).toBe(400);
      }
    });
  });
});

it('lists active entries of the program, and withdrawn ones on request', async () => {
  const active = entries.hive;
  const withdrawn = await newEntry('hive');
  expect((await send('withdraw', 'hive', { id: withdrawn })).status).toBe(204);
  const listed = async (status?: string) => {
    const query = { program_id: idOf('hive', 'program'), ...(status ? { status } : {}) };
    const { body } = await send('list', 'hive', { query });
    const ids = body.items.map(({ id }: { id: string }) => id) as string[];
    return [active, withdrawn, entries.nonHive].map((id) => ids.includes(id));
  };
  expect(await listed()).toEqual([true, false, false]);
  expect(await listed('superseded')).toEqual([false, true, false]);
  expect(await listed('all')).toEqual([true, true, false]);
  expect((await send('read', 'hive', { id: withdrawn })).body).toMatchObject({ id: withdrawn, status: 'superseded', superseded_by_id: null });
});
