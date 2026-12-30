import { DISABLED_MANIFEST } from '@waggle/connector-sdk';
import { PROGRAM_STATES } from '@waggle/contracts/enums';
import { isValidRef7 } from '@waggle/contracts/ref-codec';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createHarness, type Harness, idOf, type TenantName, TENANTS } from '../programs/_shared/testing';
import { createLinkHandlers } from './handlers';
import {
  addDestination, addHost, bindingsOf, EACH_TENANT, expectConsistent, history, linkBody, ORIGIN, PREFIX, snapshot, target, whileInsertsFail,
} from './testing';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const post = (tenant: TenantName, overrides: Record<string, unknown> = {}) =>
  call(createLinkHandlers(harness.deps).collection.POST, { caller: { tenant, role: 'marketer' }, body: linkBody(tenant, overrides) });

/** The request fails with this answer and leaves every link table exactly as it was. */
async function expectRefused(tenant: TenantName, overrides: Record<string, unknown>, status: number, code: string) {
  const before = await snapshot(harness, tenant);
  const response = await post(tenant, overrides);
  expect(response).toMatchObject({ status, body: { error: { code } } });
  expect(await snapshot(harness, tenant)).toEqual(before);
}

const capabilities = (edge: boolean, arrival: boolean) =>
  ({ ...DISABLED_MANIFEST, data_provenance_class: 'origin_measured', supports_edge_wrap: edge, supports_arrival_logging: arrival });
interface Connection {
  manifest: Record<string, unknown>;
  status?: string;
  orgWide?: boolean;
}

/** A program of its own, so that its connections can be chosen freely. */
async function addProgram(connections: Connection[]) {
  const { org_id } = TENANTS.hive;
  const [programId, bucketId] = [uuidv7(), uuidv7()];
  await harness.sql(
    org_id,
    `insert into program (org_id, id, slug, name, timezone, currency, audience_age_policy) values ($1, $2, $3, 'Synthetic program', 'UTC', 'USD', 'adult_18_plus')`,
    [org_id, programId, `p-${programId}`],
  );
  await harness.sql(org_id, `insert into source_bucket (org_id, id, program_id, key, name, channel_group) values ($1, $2, $3, 'posters', 'Posters', 'Print')`, [
    org_id, bucketId, programId,
  ]);
  for (const { manifest, status = 'active', orgWide = false } of connections) {
    await harness.sql(
      org_id,
      `insert into connection (org_id, id, program_id, connector_type, display_name, capability_manifest_json, status) values ($1, $2, $3, 'synthetic', 'Synthetic', $4, $5)`,
      [org_id, uuidv7(), orgWide ? null : programId, JSON.stringify(manifest), status],
    );
  }
  return { program_id: programId, source_bucket_id: bucketId };
}

describe.each(EACH_TENANT)('$tenant: a wrapped link', ({ tenant }) => {
  it('stores the placement, its canonical binding and link version 1 together', async () => {
    const path = `${PREFIX[tenant]}/launch`;
    const { status, body } = await post(tenant, { schedule_json: { open: target(tenant, path) } });
    expect(status).toBe(201);
    expect(isValidRef7(body.ref_code)).toBe(true);

    const [placement] = await harness.sql(TENANTS[tenant].org_id, 'select ref_code, status, version, published_form, program_id from placement_ref where id = $1', [body.id]);
    expect(placement).toEqual({ ref_code: body.ref_code, status: 'active', version: 1, published_form: 'wrapped', program_id: idOf(tenant, 'program') });
    const bindings = await bindingsOf(harness, tenant, body.id);
    expect(bindings).toHaveLength(1);
    expect(bindings[0]).toMatchObject({ host_id: idOf(tenant, 'host'), code: body.ref_code, code_kind: 'canonical', status: 'active', version: 1 });
    expect(Object.keys(bindings[0]?.schedule_json ?? {}).sort()).toEqual([...PROGRAM_STATES].sort());
    expect(bindings[0]?.schedule_json).toMatchObject({ open: target(tenant, path), closed: target(tenant), pre_open: target(tenant) });

    const versions = await history(harness, tenant, body.id);
    expectConsistent(versions, { length: 1, open: true });
    expect(versions[0]?.destination_url).toBe(`${ORIGIN}${path}`);
  });

  it.each(['short_binding', 'link_version'])('stores nothing at all when the insert into %s fails', async (table) => {
    const before = await snapshot(harness, tenant);
    const { status, body } = await whileInsertsFail(harness, tenant, table, () => post(tenant));
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain('synthetic failure');
    expect(await snapshot(harness, tenant)).toEqual(before);
  });
});

describe('connections and capabilities', () => {
  it.each([
    ['hive', 'direct', 0],
    ['hive', 'both', 1],
    ['nonHive', 'wrapped', 1],
  ] as const)('%s can publish %s with %i binding(s)', async (tenant, published_form, count) => {
    const { status, body } = await post(tenant, { published_form });
    expect(status).toBe(201);
    expect(await bindingsOf(harness, tenant, body.id)).toHaveLength(count);
    expectConsistent(await history(harness, tenant, body.id), { length: 1, open: true });
  });

  it.each(['direct', 'both'])('refuses %s for the tenant whose connection does not log arrivals', async (published_form) => {
    await expectRefused('nonHive', { published_form }, 422, 'arrival_logging_unsupported');
  });

  const FULL = capabilities(true, true);
  const NO_EDGE = 'edge_wrap_unsupported';
  const NO_ARRIVALS = 'arrival_logging_unsupported';
  // Each of them would pass a look at the two flags alone, as the database triggers take it.
  const { supports_opt_out: _omitted, ...INCOMPLETE } = FULL;
  const DAMAGED = { ...FULL, audience_age_policy: 'nobody_knows' };
  const FLAGS_ONLY = { supports_edge_wrap: true, supports_arrival_logging: true };
  it.each<[string, Connection[], Record<'wrapped' | 'direct' | 'both', string | null>]>([
    ['no connection of its own', [], { wrapped: NO_EDGE, direct: NO_ARRIVALS, both: NO_EDGE }],
    ['only an organization-wide connection', [{ manifest: FULL, orgWide: true }], { wrapped: NO_EDGE, direct: NO_ARRIVALS, both: NO_EDGE }],
    ['a pending connection', [{ manifest: FULL, status: 'pending' }], { wrapped: NO_EDGE, direct: NO_ARRIVALS, both: NO_EDGE }],
    ['a failing connection', [{ manifest: FULL, status: 'error' }], { wrapped: NO_EDGE, direct: NO_ARRIVALS, both: NO_EDGE }],
    ['a disabled connection', [{ manifest: FULL, status: 'disabled' }], { wrapped: NO_EDGE, direct: NO_ARRIVALS, both: NO_EDGE }],
    ['an empty manifest', [{ manifest: {} }], { wrapped: NO_EDGE, direct: NO_ARRIVALS, both: NO_EDGE }],
    ['edge wrap only', [{ manifest: capabilities(true, false) }], { wrapped: null, direct: NO_ARRIVALS, both: NO_ARRIVALS }],
    ['arrival logging only', [{ manifest: capabilities(false, true) }], { wrapped: NO_EDGE, direct: null, both: NO_EDGE }],
    ...Object.entries({ INCOMPLETE, DAMAGED, FLAGS_ONLY }).map(([name, manifest]): [string, Connection[], Record<'wrapped' | 'direct' | 'both', string>] =>
      [`a manifest that cannot be read (${name})`, [{ manifest }], { wrapped: NO_EDGE, direct: NO_ARRIVALS, both: NO_EDGE }]),
    ['a damaged manifest next to a good one', [{ manifest: DAMAGED }, { manifest: FULL }], { wrapped: null, direct: null, both: null }],
    ['a good manifest next to a damaged one', [{ manifest: FULL }, { manifest: DAMAGED }], { wrapped: null, direct: null, both: null }],
    ['one connection for each', [{ manifest: capabilities(true, false) }, { manifest: capabilities(false, true) }], { wrapped: null, direct: null, both: null }],
  ])('a program with %s', async (_, connections, expected) => {
    const program = await addProgram(connections);
    for (const [published_form, code] of Object.entries(expected)) {
      if (code !== null) await expectRefused('hive', { ...program, published_form }, 422, code);
      else expect((await post('hive', { ...program, published_form })).status).toBe(201);
    }
  });
});

describe('the host', () => {
  it.each([{ host_id: undefined }, { host_id: null }])('is required for a short link when the organization has no default: %j', async (host) => {
    await expectRefused('hive', { ...host, published_form: 'wrapped' }, 422, 'host_required');
    await expectRefused('hive', { ...host, published_form: 'both' }, 422, 'host_required');
    expect((await post('hive', { ...host, published_form: 'direct', schedule_json: undefined })).status).toBe(201);
  });

  it.each(['pending', 'retired'])('is refused while it is %s', async (status) => {
    await expectRefused('hive', { host_id: await addHost(harness, 'hive', { status }) }, 422, 'host_unavailable');
  });

  it('comes from the request first, then from the organization', async () => {
    const { org_id } = TENANTS.nonHive;
    const setDefault = (hostId: string | null) => harness.sql(org_id, 'update organization set default_host_id = $2 where id = $1', [org_id, hostId]);
    const hostOf = async (response: Awaited<ReturnType<typeof post>>) => {
      expect(response.status).toBe(201);
      return (await bindingsOf(harness, 'nonHive', response.body.id)).map(({ host_id }) => host_id);
    };
    const defaultHost = await addHost(harness, 'nonHive', { shared: true });
    await setDefault(defaultHost);
    expect(await hostOf(await post('nonHive', { host_id: undefined }))).toEqual([defaultHost]);
    expect(await hostOf(await post('nonHive'))).toEqual([idOf('nonHive', 'host')]);

    await setDefault(await addHost(harness, 'nonHive', { status: 'retired' }));
    await expectRefused('nonHive', { host_id: undefined }, 422, 'host_unavailable');
    await setDefault(null);
  });
});

describe('the schedule', () => {
  it.each([undefined, null, {}])('is required for a short link: %j', async (schedule_json) => {
    await expectRefused('hive', { schedule_json }, 422, 'schedule_required');
    await expectRefused('hive', { schedule_json, published_form: 'both' }, 422, 'schedule_required');
  });

  it.each(['/admin', '//evil.example.invalid/apply', '/apply/%2e%2e/admin'])('refuses the path %s', async (path) => {
    await expectRefused('hive', { schedule_json: { closed: target('hive', path) } }, 422, 'path_not_allowed');
  });

  it('refuses the arrival route of a destination, even under an allowed prefix', async () => {
    const id = await addDestination(harness, 'hive', { prefixes: ['/other', '/r'], arrival: 'https://second.example.invalid/r/{ref}' });
    await expectRefused('hive', { schedule_json: { closed: { destination_id: id, path_override: '/r/7K3QXMT' } } }, 422, 'path_not_allowed');
    expect((await post('hive', { schedule_json: { closed: { destination_id: id, path_override: '/other' } } })).status).toBe(201);
    const landing = await addDestination(harness, 'hive', { prefixes: ['/r'], arrival: 'https://second.example.invalid/r/{ref}' });
    await expectRefused('hive', { schedule_json: { closed: { destination_id: landing } } }, 422, 'path_not_allowed');
  });

  it('refuses a retired destination, as the default and as a target', async () => {
    const retired = await addDestination(harness, 'hive', { status: 'retired' });
    await expectRefused('hive', { destination_id: retired }, 422, 'destination_unavailable');
    await expectRefused('hive', { schedule_json: { closed: { destination_id: retired } } }, 422, 'destination_unavailable');
  });

  it('refuses a state that does not exist', async () => {
    await expectRefused('hive', { schedule_json: { someday: target('hive') } }, 400, 'invalid_request');
  });
});

describe('the universal default', () => {
  const bucket = { source_bucket_id: idOf('hive', 'source_bucket', { key: 'linkedin' }), is_universal_default: true };
  const angle = idOf('hive', 'program_tag', { dimension: 'angle' });
  const format = idOf('hive', 'program_tag', { dimension: 'format' });

  it.each([{ angle_tag_id: angle }, { format_tag_id: format }, { angle_tag_id: angle, format_tag_id: format }])('refuses creative tags: %j', async (tags) => {
    await expectRefused('hive', { ...bucket, ...tags }, 422, 'tags_forbidden_on_default');
  });

  it('exists at most once per bucket', async () => {
    expect((await post('hive', bucket)).status).toBe(201);
    await expectRefused('hive', bucket, 409, 'universal_default_exists');
  });

  it('is the only kind of link that refuses them, and each tag needs its own dimension', async () => {
    const { status, body } = await post('hive', { angle_tag_id: angle, format_tag_id: format });
    expect(status).toBe(201);
    expect((await history(harness, 'hive', body.id))[0]?.angle_tag_key).toBe('prizes');
    await expectRefused('hive', { angle_tag_id: format }, 422, 'tag_dimension_mismatch');
  });
});

describe('manual_note', () => {
  it('is stored as typed and never reported as verified', async () => {
    const { status, body } = await post('hive', { manual_note: '  About 40 scans, counted by hand  ' });
    expect(status).toBe(201);
    expect(body.manual_note).toBe('About 40 scans, counted by hand');
    expect(JSON.stringify(body)).not.toMatch(/(?<!un)verified/i);
  });

  it.each([{ manual_note_verified: true }, { verified: true }])('cannot be declared verified: %j', async (claim) => {
    await expectRefused('hive', { manual_note: 'Checked', ...claim }, 400, 'invalid_request');
  });
});
