import type { Role } from '@waggle/contracts/enums';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EACH_TENANT, otherTenant } from '../links/testing';
import { call, type CallOptions, createHarness, type Harness, idOf, type TenantName, TENANTS } from '../programs/_shared/testing';
import { createViewHandlers } from './handlers';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

type View = 'links' | 'overview' | 'link' | 'bucket';
const VIEWS: View[] = ['links', 'overview', 'link', 'bucket'];

/** What each view names: the first two a program, the inspector a placement or a source bucket. */
const TABLE = { links: 'program', overview: 'program', link: 'placement_ref', bucket: 'source_bucket' } as const;

function send(view: View, tenant: TenantName, { id = idOf(tenant, TABLE[view]), ...options }: CallOptions = {}) {
  const handlers = createViewHandlers(harness.deps);
  const base: CallOptions = { caller: { tenant, role: 'owner' } };
  if (view === 'links' || view === 'overview') return call(handlers[view].GET, { ...base, query: { program_id: id }, ...options });
  return call(handlers.link.GET, { ...base, id, ...options });
}

describe.each(VIEWS)('%s', (view) => {
  it('answers 401 without a session', async () => {
    expect(await send(view, 'hive', { caller: null })).toMatchObject({ status: 401, body: { error: { code: 'unauthorized' } } });
  });

  // Sources and rates could bias a blind review, so a reviewer sees none of them.
  it.each<Role | null>([null, 'reviewer', 'volunteer', 'partner'])('answers 403 to the role %s', async (role) => {
    expect(await send(view, 'hive', { caller: { tenant: 'hive', role } })).toMatchObject({ status: 403, body: { error: { code: 'forbidden' } } });
  });

  it.each<Role>(['owner', 'admin', 'marketer', 'outreach', 'analyst'])('is open to %s and never cached', async (role) => {
    const { status, headers } = await send(view, 'hive', { caller: { tenant: 'hive', role } });
    expect(status).toBe(200);
    expect(headers.get('cache-control')).toBe('no-store');
  });

  it('answers 403 in an organization the caller does not belong to, whether or not the item exists', async () => {
    const outsider = { caller: { tenant: 'hive', role: 'owner' }, orgId: TENANTS.nonHive.org_id } as const;
    const [existing, missing] = [await send(view, 'nonHive', outsider), await send(view, 'nonHive', { ...outsider, id: uuidv7() })];
    expect(existing.status).toBe(403);
    expect([missing.status, missing.body]).toEqual([existing.status, existing.body]);
  });

  it.each(EACH_TENANT)("answers 404 for another tenant's item just as for a missing one ($tenant)", async ({ tenant }) => {
    const [foreign, missing] = [
      await send(view, tenant, { id: idOf(otherTenant(tenant), TABLE[view]) }), await send(view, tenant, { id: uuidv7() }),
    ];
    expect(foreign).toMatchObject({ status: 404, body: { error: { code: 'not_found' } } });
    expect(foreign.body).toEqual(missing.body);
  });
});

it('needs a well-formed program, and an id that could name something', async () => {
  for (const view of ['links', 'overview'] as const) {
    expect((await send(view, 'hive', { id: 'not-an-id' })).status).toBe(400);
    expect((await send(view, 'hive', { query: {} })).status).toBe(400);
  }
  expect((await send('link', 'hive', { id: 'not-an-id' })).status).toBe(404);
});
