import type { EdgePublisherPort } from '@waggle/contracts/ports';
import { EdgePublishError } from '@waggle/edge-client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { call, createHarness, type Harness, idOf, type TenantName, TENANTS } from '../programs/_shared/testing';
import { createLinkHandlers } from './handlers';
import {
  addDestination, bindingsOf, EACH_TENANT, expectConsistent, history, linkBody, ORIGIN, overlapping, PREFIX, snapshot, target, whileInsertsFail,
} from './testing';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const as = (tenant: TenantName) => ({ caller: { tenant, role: 'marketer' as const } });
const patch = (tenant: TenantName, id: string, body: Record<string, unknown>) =>
  call(createLinkHandlers(harness.deps).item.PATCH, { ...as(tenant), id, body });
const retire = (tenant: TenantName, id: string) => call(createLinkHandlers(harness.deps).item.DELETE, { ...as(tenant), id });
const to = (tenant: TenantName, path: string) => ({ schedule_json: { open: target(tenant, `${PREFIX[tenant]}${path}`) } });

async function create(tenant: TenantName, overrides: Record<string, unknown> = {}): Promise<{ id: string; ref_code: string }> {
  const { status, body } = await call(createLinkHandlers(harness.deps).collection.POST, { ...as(tenant), body: linkBody(tenant, overrides) });
  expect(status).toBe(201);
  return body;
}

async function expectUnchanged(tenant: TenantName, request: () => ReturnType<typeof patch>, status: number, code?: string) {
  const before = await snapshot(harness, tenant);
  const response = await request();
  expect(response.status).toBe(status);
  if (code !== undefined) expect(response.body.error.code).toBe(code);
  expect(await snapshot(harness, tenant)).toEqual(before);
}

const urls = async (tenant: TenantName, id: string) => (await history(harness, tenant, id)).map(({ destination_url }) => destination_url);

describe.each(EACH_TENANT)('$tenant: a change of where a wrapped link leads', ({ tenant }) => {
  it('appends version 2 and closes version 1 where it begins', async () => {
    const { id } = await create(tenant);
    const [first] = await history(harness, tenant, id);
    expect((await patch(tenant, id, to(tenant, '/second'))).status).toBe(200);

    const versions = await history(harness, tenant, id);
    expectConsistent(versions, { length: 2, open: true });
    expect(versions[0]).toEqual({ ...first, to: versions[1]?.from });
    expect(versions[1]?.destination_url).toBe(`${ORIGIN}${PREFIX[tenant]}/second`);
    const [binding] = await bindingsOf(harness, tenant, id);
    expect(binding).toMatchObject({ version: 2, status: 'active', schedule_json: { open: target(tenant, `${PREFIX[tenant]}/second`), closed: target(tenant) } });
  });

  it('stays consistent when several people edit at the same moment', async () => {
    const { id } = await create(tenant);
    const paths = ['/a', '/b', '/c'];
    const edits = paths.map((path) => () => patch(tenant, id, to(tenant, path)));
    const responses = await overlapping(harness, tenant, { table: 'placement_ref', id }, edits);
    expect(responses.map(({ status }) => status)).toEqual([200, 200, 200]);

    const versions = await history(harness, tenant, id);
    expectConsistent(versions, { length: 4, open: true });
    expect(versions.slice(1).map(({ destination_url }) => destination_url).sort()).toEqual(paths.map((path) => `${ORIGIN}${PREFIX[tenant]}${path}`));
    const [binding] = await bindingsOf(harness, tenant, id);
    expect(`${ORIGIN}${binding?.schedule_json.open.path_override}`).toBe(versions[3]?.destination_url);
    expect(binding?.version).toBe(4);
  });
});

describe('PATCH appends a version', () => {
  it('for each of several edits in a row', async () => {
    const { id } = await create('hive');
    for (const path of ['/1', '/2', '/3']) expect((await patch('hive', id, to('hive', path))).status).toBe(200);
    expectConsistent(await history(harness, 'hive', id), { length: 4, open: true });
    expect(await urls('hive', id)).toEqual(['', '/1', '/2', '/3'].map((path) => `${ORIGIN}/apply${path}`));
  });

  it('for a schedule change of a state that is not current', async () => {
    const { id } = await create('hive');
    expect((await patch('hive', id, { schedule_json: { open: target('hive'), closed: target('hive', '/apply/waitlist') } })).status).toBe(200);
    expectConsistent(await history(harness, 'hive', id), { length: 2, open: true });
    expect(await urls('hive', id)).toEqual([`${ORIGIN}/apply`, `${ORIGIN}/apply`]);
  });

  it.each([
    ['direct', {}],
    ['wrapped', { schedule_json: { open: { path_override: '/other/launch' } } }],
  ] as const)('for a new destination of a %s link', async (published_form, change) => {
    const destination_id = await addDestination(harness, 'hive');
    const { id } = await create('hive', { published_form });
    const schedule = 'schedule_json' in change ? { schedule_json: { open: { destination_id, ...change.schedule_json.open } } } : {};
    expect((await patch('hive', id, { destination_id, ...schedule })).status).toBe(200);
    expectConsistent(await history(harness, 'hive', id), { length: 2, open: true });
    const path = published_form === 'direct' ? '/other' : '/other/launch';
    expect(await urls('hive', id)).toEqual([`${ORIGIN}/apply`, `https://second.example.invalid${path}`]);
    // States that were left out now follow the new default destination.
    for (const { schedule_json } of await bindingsOf(harness, 'hive', id)) expect(schedule_json.closed.destination_id).toBe(destination_id);
  });

  it('for a new creative tag, so that earlier clicks keep the tag they came with', async () => {
    const tag = (slug: string) => idOf('hive', 'program_tag', { slug });
    const { id } = await create('hive', { angle_tag_id: tag('prizes') });
    expect((await patch('hive', id, { angle_tag_id: tag('founders') })).status).toBe(200);
    const versions = await history(harness, 'hive', id);
    expectConsistent(versions, { length: 2, open: true });
    expect(versions.map(({ angle_tag_key }) => angle_tag_key)).toEqual(['prizes', 'founders']);
  });

  it('for every change of form, and keeps the printed code', async () => {
    const link = await create('hive', { published_form: 'both' });
    const [first] = await bindingsOf(harness, 'hive', link.id);
    expect((await patch('hive', link.id, { published_form: 'direct' })).status).toBe(200);
    const [off] = await bindingsOf(harness, 'hive', link.id);
    expect(off?.status).toBe('retired');
    expect((await patch('hive', link.id, { published_form: 'both', host_id: idOf('hive', 'host'), ...to('hive', '/back') })).status).toBe(200);

    const bindings = await bindingsOf(harness, 'hive', link.id);
    expect(bindings).toMatchObject([{ code: link.ref_code, status: 'active', schedule_json: { open: target('hive', '/apply/back') } }]);
    // The edge ignores a publish whose version is not higher than the one it has (V3 §3.5).
    expect([first, off, bindings[0]].map((binding) => binding?.version)).toEqual([1, 2, 3]);
    expectConsistent(await history(harness, 'hive', link.id), { length: 3, open: true });
  });
});

describe('PATCH appends no version', () => {
  it.each([{ label: 'Renamed' }, { manual_note: 'Hung up next to the door' }, { label: 'Renamed', manual_note: null }])('for an edit of the text: %j', async (text) => {
    const { id } = await create('hive', { manual_note: 'First note' });
    const [versions, bindings] = [await history(harness, 'hive', id), await bindingsOf(harness, 'hive', id)];
    const { status, body } = await patch('hive', id, text);
    expect(status).toBe(200);
    expect(body).toMatchObject(text);
    expect(await history(harness, 'hive', id)).toEqual(versions);
    expect(await bindingsOf(harness, 'hive', id)).toEqual(bindings);
  });

  it.each(['ref_code', 'program_id', 'source_bucket_id', 'status', 'version', 'is_universal_default'])('and changes nothing when it names %s', async (key) => {
    const { id } = await create('hive');
    const value = { ref_code: '7K3QXMT', status: 'retired', version: 9, is_universal_default: true }[key] ?? idOf('hive', key === 'program_id' ? 'program' : 'source_bucket');
    await expectUnchanged('hive', () => patch('hive', id, { label: 'Renamed', ...to('hive', '/x'), [key]: value }), 400);
  });

  it('when the new target is refused, and the old version stays open', async () => {
    const { id } = await create('hive');
    const retired = await addDestination(harness, 'hive', { status: 'retired' });
    await expectUnchanged('hive', () => patch('hive', id, { schedule_json: { open: target('hive', '/admin') } }), 422, 'path_not_allowed');
    await expectUnchanged('hive', () => patch('hive', id, { schedule_json: { open: { destination_id: retired } } }), 422, 'destination_unavailable');
    await expectUnchanged('hive', () => whileInsertsFail(harness, 'hive', 'link_version', () => patch('hive', id, to('hive', '/x'))), 500);
  });

  it.each(['direct', 'both'])('when the program cannot support the new form: %s', async (published_form) => {
    const { id } = await create('nonHive');
    await expectUnchanged('nonHive', () => patch('nonHive', id, { published_form }), 422, 'arrival_logging_unsupported');
  });
});

describe('DELETE', () => {
  it('retires the link, closes its version once, writes one audit row and keeps every row', async () => {
    const orgId = TENANTS.hive.org_id;
    const { id, ref_code } = await create('hive', { label: 'Poster by the lift', manual_note: 'Private remark' });
    await patch('hive', id, to('hive', '/second'));
    const [open, before] = [await history(harness, 'hive', id), await snapshot(harness, 'hive')];
    expect(await retire('hive', id)).toMatchObject({ status: 204, body: null });

    const versions = await history(harness, 'hive', id);
    expectConsistent(versions, { length: 2, open: false });
    expect(versions).toEqual([open[0], { ...open[1], to: versions[1]?.to }]);
    expect(await harness.sql(orgId, 'select ref_code, status, retired_at is not null as dated from placement_ref where id = $1', [id])).toEqual([
      { ref_code, status: 'retired', dated: true },
    ]);
    expect(await bindingsOf(harness, 'hive', id)).toMatchObject([{ code: ref_code, status: 'retired', version: 3 }]);

    const after = await snapshot(harness, 'hive');
    for (const [table, rows] of Object.entries(before)) expect(after[table as keyof typeof after]).toHaveLength(rows.length + (table === 'audit_log' ? 1 : 0));
    const audit = await harness.sql(orgId, 'select action, actor_type, actor_user_id, target_type, metadata_json from audit_log where target_id = $1', [id]);
    expect(audit).toMatchObject([{ action: 'link.retired', actor_type: 'user', actor_user_id: idOf('hive', 'auth.user'), target_type: 'placement_ref' }]);
    expect(JSON.stringify(audit)).not.toMatch(/Poster|remark/);
  });

  describe('and the edge', () => {
    type Published = { status: string; version: number; stored: string | undefined };

    /** Notes what it is asked to publish and what the database says at that moment, on a connection of its own. */
    function edge(id: string, { fails = false } = {}) {
      const published: Published[] = [];
      const port: EdgePublisherPort = {
        publishHostMapping: async () => ({ written: true }),
        publishProgramState: async () => ({ written: true }),
        publishBinding: async ({ status, v }) => {
          const [row] = await harness.sql<{ status: string }>(TENANTS.hive.org_id, 'select status from placement_ref where id = $1', [id]);
          published.push({ status, version: v, stored: row?.status });
          if (fails) throw new EdgePublishError('edge_unavailable');
          return { written: true };
        },
      };
      const send = async () => {
        const { status, body, headers } = await call(createLinkHandlers({ ...harness.deps, edgePublisher: port }).item.DELETE, { ...as('hive'), id });
        return [status, body, headers.get('x-edge-sync-status')];
      };
      return { published, send };
    }

    it.each(['wrapped', 'both'])('hears of a retired %s link after the commit, and nothing of a second DELETE', async (published_form) => {
      const { id } = await create('hive', { published_form });
      const { published, send } = edge(id);
      expect(await send()).toEqual([204, null, 'synced']);
      expect(published).toEqual([{ status: 'retired', version: 2, stored: 'retired' }]);
      expect(await send()).toEqual([204, null, 'not_applicable']);
      expect(published).toHaveLength(1);
    });

    it('may fail: the link stays retired, and the log names the class of the error only', async () => {
      const { id, ref_code } = await create('hive');
      const { published, send } = edge(id, { fails: true });
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(await send()).toEqual([204, null, 'pending']);
      const logged = log.mock.calls;
      log.mockRestore();
      expect(published).toHaveLength(1);
      expect(logged).toEqual([['[links] retire_edge_publish_failed', { errorClass: 'ApiError' }]]);
      expect(JSON.stringify(logged)).not.toContain(ref_code);
      expect(await bindingsOf(harness, 'hive', id)).toMatchObject([{ status: 'retired' }]);
    });

    it('is pending without a publisher', async () => {
      const { id } = await create('hive');
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      expect((await retire('hive', id)).headers.get('x-edge-sync-status')).toBe('pending');
      log.mockRestore();
    });

    it('has nothing to do with a direct link', async () => {
      const { id } = await create('hive', { published_form: 'direct' });
      const { published, send } = edge(id);
      expect(await send()).toEqual([204, null, 'not_applicable']);
      expect(published).toEqual([]);
    });

    it('is written to without holding a database connection', async () => {
      const links = [];
      for (let n = 0; n < 12; n += 1) links.push((await create('hive')).id); // more than the pool has connections
      let [waiting, release] = [0, () => {}];
      const allWait = new Promise<void>((resolve) => { release = resolve; });
      const port: EdgePublisherPort = {
        publishHostMapping: async () => ({ written: true }),
        publishProgramState: async () => ({ written: true }),
        publishBinding: async () => {
          waiting += 1;
          if (waiting === links.length) release();
          await allWait;
          return { written: true };
        },
      };
      const { DELETE } = createLinkHandlers({ ...harness.deps, edgePublisher: port }).item;
      const answers = await Promise.all(links.map((id) => call(DELETE, { ...as('hive'), id })));
      expect(answers.map(({ headers }) => headers.get('x-edge-sync-status'))).toEqual(links.map(() => 'synced'));
    });
  });

  it('is final: neither a second DELETE nor a PATCH touches the history again', async () => {
    const { id } = await create('hive');
    await retire('hive', id);
    const before = await snapshot(harness, 'hive');
    await retire('hive', id);
    expect((await patch('hive', id, to('hive', '/revived'))).status).toBe(409);
    expect((await patch('hive', id, { label: 'Renamed' })).status).toBe(409);
    expect(await snapshot(harness, 'hive')).toEqual(before);
  });

  it('leaves no open version when an edit happens at the same moment', async () => {
    const { id } = await create('hive');
    const requests = [() => patch('hive', id, to('hive', '/late')), () => retire('hive', id)];
    const [edit, removal] = await overlapping(harness, 'hive', { table: 'placement_ref', id }, requests);
    expect(removal?.status).toBe(204);
    expectConsistent(await history(harness, 'hive', id), { length: edit?.status === 200 ? 2 : 1, open: false });
    expect(await bindingsOf(harness, 'hive', id)).toMatchObject([{ status: 'retired' }]);
  });
});
