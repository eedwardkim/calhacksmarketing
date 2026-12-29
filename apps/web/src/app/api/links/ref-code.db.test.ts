import { REF_CODE_MAX_RETRIES } from '@waggle/contracts/constants';
import type * as RefCodec from '@waggle/contracts/ref-codec';
import { generateRef7 } from '@waggle/contracts/ref-codec';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { call, createHarness, type Harness, idOf, type TenantName, TENANTS } from '../programs/_shared/testing';
import { createLinkHandlers } from './handlers';
import { addHost, bindingsOf, expectConsistent, history, linkBody, snapshot, target } from './testing';

// The only seam: the generator is a spy around the real one, so a test can choose the codes to be drawn.
vi.mock('@waggle/contracts/ref-codec', async (importOriginal) => {
  const original = await importOriginal<typeof RefCodec>();
  return { ...original, generateRef7: vi.fn(original.generateRef7) };
});
const generate = vi.mocked(generateRef7);

/** Belongs to a placement of the first tenant's fixture. */
const TAKEN = '7K3QXMT';
const ATTEMPTS = REF_CODE_MAX_RETRIES + 1;

let harness: Harness;
let sharedHost: string;
beforeAll(async () => {
  harness = await createHarness();
  sharedHost = await addHost(harness, 'hive', { shared: true });
});
afterAll(() => harness?.close());

beforeEach(() => {
  generate.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  generate.mockReset(); // back to the real generator, and forgets codes that were not drawn
  vi.mocked(console.warn).mockRestore();
  vi.mocked(console.error).mockRestore();
});

const post = (tenant: TenantName, overrides: Record<string, unknown> = {}) =>
  call(createLinkHandlers(harness.deps).collection.POST, { caller: { tenant, role: 'marketer' }, body: linkBody(tenant, overrides) });

const drawTaken = (times: number, code = TAKEN) => {
  for (let i = 0; i < times; i++) generate.mockReturnValueOnce(code);
};

async function expectComplete(tenant: TenantName, link: { id: string; ref_code: string }) {
  expect(await bindingsOf(harness, tenant, link.id)).toMatchObject([{ code: link.ref_code, code_kind: 'canonical', status: 'active', version: 1 }]);
  expectConsistent(await history(harness, tenant, link.id), { length: 1, open: true });
}

describe('a code that is already used by the same tenant', () => {
  it.each([1, REF_CODE_MAX_RETRIES])('is replaced after %i collision(s), in the same transaction', async (collisions) => {
    const before = await snapshot(harness, 'hive');
    drawTaken(collisions);
    const { status, body } = await post('hive');
    expect(status).toBe(201);
    expect(generate).toHaveBeenCalledTimes(collisions + 1);
    expect(body.ref_code).not.toBe(TAKEN);
    await expectComplete('hive', body);

    const after = await snapshot(harness, 'hive');
    for (const table of ['placement_ref', 'short_binding', 'link_version'] as const) {
      expect(after[table]).toHaveLength(before[table].length + 1);
      expect(after[table]).toEqual(expect.arrayContaining(before[table]));
    }
  });

  it(`gives up after ${REF_CODE_MAX_RETRIES} retries, stores nothing and leaves the connection usable`, async () => {
    const before = await snapshot(harness, 'hive');
    generate.mockReturnValue(TAKEN);
    const { status, body } = await post('hive');
    expect(status).toBeGreaterThanOrEqual(400);
    expect(body.error.code).not.toBe('internal_error'); // a handled failure, not an aborted transaction
    expect(body.error.message).not.toContain(TAKEN);
    expect(generate).toHaveBeenCalledTimes(ATTEMPTS);
    expect(await snapshot(harness, 'hive')).toEqual(before);

    generate.mockReset();
    expect((await post('hive')).status).toBe(201);
  });

  it('is also replaced for a direct link, which has no binding', async () => {
    drawTaken(2);
    const { status, body } = await post('hive', { published_form: 'direct' });
    expect(status).toBe(201);
    expect(body.ref_code).not.toBe(TAKEN);
    expect(generate).toHaveBeenCalledTimes(3);
  });

  it('is also replaced when a UTM link is promoted', async () => {
    drawTaken(1);
    const { status, body } = await call(createLinkHandlers(harness.deps).promoteUtm.POST, { body: { ...linkBody('hive'), utm_source: 'forum', utm_medium: 'post' } });
    expect(status).toBe(201);
    await expectComplete('hive', body.link);
    const rules = await harness.sql(TENANTS.hive.org_id, 'select placement_ref_id from utm_match_rule where id = $1', [body.utm_match_rule.id]);
    expect(rules).toEqual([{ placement_ref_id: body.link.id }]);
  });
});

describe('a code that another tenant uses on a shared host', () => {
  it('is replaced, and the placement of the failed attempt is rolled back with its binding', async () => {
    const foreign = await post('nonHive', { host_id: sharedHost });
    expect(foreign.status).toBe(201);
    drawTaken(2, foreign.body.ref_code);
    const { status, body } = await post('hive', { host_id: sharedHost });
    expect(status).toBe(201);
    expect(body.ref_code).not.toBe(foreign.body.ref_code);
    await expectComplete('hive', body);
    const leftovers = await harness.sql(TENANTS.hive.org_id, 'select id from placement_ref where ref_code = $1', [foreign.body.ref_code]);
    expect(leftovers).toEqual([]);
  });

  it('answers exactly like a code of the same tenant when every attempt collides', async () => {
    const foreign = await post('nonHive', { host_id: sharedHost });
    generate.mockReturnValue(foreign.body.ref_code);
    const before = await snapshot(harness, 'hive');
    const taken = await post('hive', { host_id: sharedHost });
    expect(await snapshot(harness, 'hive')).toEqual(before);
    generate.mockReturnValue(TAKEN);
    const own = await post('hive', { host_id: sharedHost });
    expect([taken.status, taken.body]).toEqual([own.status, own.body]);
  });

  it('is settled between two tenants that draw the same code at the same moment', async () => {
    drawTaken(2, 'R4ND0MA');
    const links = await Promise.all([post('hive', { host_id: sharedHost }), post('nonHive', { host_id: sharedHost })]);
    expect(links.map(({ status }) => status)).toEqual([201, 201]);
    expect(links.filter(({ body }) => body.ref_code === 'R4ND0MA')).toHaveLength(1);
    await expectComplete('hive', links[0]?.body);
    await expectComplete('nonHive', links[1]?.body);
  });

  it('cannot be added to a direct link afterwards, and the answer names no owner (V3 §2.1)', async () => {
    const foreign = await post('nonHive', { host_id: sharedHost });
    drawTaken(1, foreign.body.ref_code);
    const direct = await post('hive', { published_form: 'direct' });
    expect(direct.body.ref_code).toBe(foreign.body.ref_code); // codes are unique per tenant and per host only
    const before = await snapshot(harness, 'hive');
    const { status, body } = await call(createLinkHandlers(harness.deps).item.PATCH, {
      id: direct.body.id,
      body: { published_form: 'both', host_id: sharedHost, schedule_json: { open: target('hive') } },
    });
    expect(status).toBe(409);
    expect(body.error.message).toBe('Code unavailable on this host');
    expect(await snapshot(harness, 'hive')).toEqual(before);
    // Its own host is free, so the same change works there.
    const retry = await call(createLinkHandlers(harness.deps).item.PATCH, {
      id: direct.body.id,
      body: { published_form: 'both', host_id: idOf('hive', 'host'), schedule_json: { open: target('hive') } },
    });
    expect(retry.status).toBe(200);
  });
});
