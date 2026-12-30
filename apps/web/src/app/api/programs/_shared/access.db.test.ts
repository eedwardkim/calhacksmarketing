import type { Role } from '@waggle/contracts/enums';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCampaignHandlers } from '../../campaigns/handlers';
import { createSourceBucketHandlers } from '../../source-buckets/handlers';
import { createStageHandlers } from '../../stages/handlers';
import { createTagHandlers } from '../../tags/handlers';
import { createProgramHandlers } from '../handlers';
import type { RouteDeps, RouteHandler } from './http';
import { call, type CallOptions, createHarness, type Harness, idOf, type TenantName, TENANTS } from './testing';

// The rules that all five groups share: who may call, for which organization, and what an id may look like.

interface Handlers {
  collection: Record<'GET' | 'POST', RouteHandler<unknown>>;
  item: Record<'GET' | 'PATCH' | 'DELETE', RouteHandler<{ id: string }>>;
}

interface Group {
  group: string;
  table: 'program' | 'campaign' | 'program_tag' | 'source_bucket' | 'program_stage';
  create: (deps: RouteDeps) => Handlers;
  /** A valid new row, without program_id. */
  row: Record<string, unknown>;
  patch: Record<string, unknown>;
}

const GROUPS: Group[] = [
  {
    group: 'programs', table: 'program', create: createProgramHandlers,
    row: { slug: 'spring-2027', name: 'Spring 2027', timezone: 'Europe/Berlin', currency: 'EUR', audience_age_policy: 'adult_18_plus' },
    patch: { name: 'Changed' },
  },
  {
    group: 'campaigns', table: 'campaign', create: createCampaignHandlers,
    row: { key: 'deadline_week', name: 'Deadline week', starts_at: '2026-10-01T00:00:00Z', ends_at: '2026-10-08T00:00:00Z' },
    patch: { name: 'Changed' },
  },
  {
    group: 'tags', table: 'program_tag', create: createTagHandlers,
    row: { dimension: 'angle', slug: 'new-angle', label: 'New angle' },
    patch: { label: 'Changed' },
  },
  {
    group: 'source-buckets', table: 'source_bucket', create: createSourceBucketHandlers,
    row: { key: 'podcasts', name: 'Podcasts', channel_group: 'Audio' },
    patch: { name: 'Changed' },
  },
  {
    group: 'stages', table: 'program_stage', create: createStageHandlers,
    row: {
      key: 'waitlisted', label: 'Waitlisted', position: 9, stage_kind: 'custom', is_terminal: false, is_reversible: true, is_funnel_eligible: false,
      is_repeatable: false, is_decision_blind: false, supports_section_progress: false,
    },
    patch: { label: 'Changed' },
  },
];
const PROGRAM_SCOPED = GROUPS.filter(({ table }) => table !== 'program');

const campaignIds: Record<TenantName, string> = { hive: uuidv7(), nonHive: uuidv7() };
let harness: Harness;

beforeAll(async () => {
  harness = await createHarness();
  for (const tenant of ['hive', 'nonHive'] as const) {
    await harness.sql(
      TENANTS[tenant].org_id,
      `insert into campaign (org_id, id, program_id, key, name, starts_at, ends_at) values ($1, $2, $3, 'launch', 'Launch', '2026-09-01T00:00:00Z', '2026-09-08T00:00:00Z')`,
      [TENANTS[tenant].org_id, campaignIds[tenant], idOf(tenant, 'program')],
    );
  }
});
afterAll(() => harness?.close());

const rowId = (tenant: TenantName, { table }: Group) => (table === 'campaign' ? campaignIds[tenant] : idOf(tenant, table));

const snapshot = async (tenant: TenantName, { table }: Group) =>
  harness.sql(TENANTS[tenant].org_id, `select * from ${table} order by id`);

/** The five requests of a group, all of them valid and aimed at the rows of `tenant`. */
function requests(group: Group, tenant: TenantName, common: CallOptions = {}) {
  const { collection, item } = group.create(harness.deps);
  const programId = idOf(tenant, 'program');
  const id = rowId(tenant, group);
  const body = group.table === 'program' ? group.row : { program_id: programId, ...group.row };
  return {
    list: () => call(collection.GET, { query: { program_id: programId }, ...common }),
    create: () => call(collection.POST, { body, ...common }),
    read: () => call(item.GET, { id, ...common }),
    update: () => call(item.PATCH, { id, body: group.patch, ...common }),
    remove: () => call(item.DELETE, { id, ...common }),
  };
}

async function answers(calls: Record<string, () => ReturnType<typeof call>>) {
  const result: Record<string, string> = {};
  for (const [name, run] of Object.entries(calls)) {
    const { status, body } = await run();
    result[name] = `${status} ${body?.error?.code ?? 'ok'}`;
  }
  return result;
}
const all = (outcome: string) => ({ list: outcome, create: outcome, read: outcome, update: outcome, remove: outcome });

describe.each(GROUPS)('$group', (group) => {
  it('answers 401 without a session', async () => {
    const before = await snapshot('hive', group);
    expect(await answers(requests(group, 'hive', { caller: null }))).toEqual(all('401 unauthorized'));
    expect(await snapshot('hive', group)).toEqual(before);
  });

  it('answers 403 to someone without a role in the organization', async () => {
    expect(await answers(requests(group, 'hive', { caller: { tenant: 'hive', role: null } }))).toEqual(all('403 forbidden'));
  });

  it.each<Role>(['analyst', 'reviewer', 'volunteer', 'partner'])('answers 403 to a write by role %s and stores nothing', async (role) => {
    const before = await snapshot('hive', group);
    const { create, update, remove } = requests(group, 'hive', { caller: { tenant: 'hive', role } });
    expect(await answers({ create, update, remove })).toEqual({ create: '403 forbidden', update: '403 forbidden', remove: '403 forbidden' });
    expect(await snapshot('hive', group)).toEqual(before);
  });

  it('answers 403 to a request that names an organization the caller does not belong to', async () => {
    const before = await snapshot('nonHive', group);
    expect(await answers(requests(group, 'nonHive', { orgId: TENANTS.nonHive.org_id }))).toEqual(all('403 forbidden'));
    expect(await snapshot('nonHive', group)).toEqual(before);
  });

  it("answers 404 to another tenant's id under the caller's own organization", async () => {
    const before = await snapshot('nonHive', group);
    const { read, update, remove } = requests(group, 'nonHive');
    expect(await answers({ read, update, remove })).toEqual({ read: '404 not_found', update: '404 not_found', remove: '404 not_found' });
    expect(await snapshot('nonHive', group)).toEqual(before);
  });

  it("lists the caller's own rows only", async () => {
    const { status, body } = await requests(group, 'hive').list();
    expect(status).toBe(200);
    const ids = (body.items as { id: string }[]).map(({ id }) => id);
    expect(ids).toContain(rowId('hive', group));
    expect(ids).not.toContain(rowId('nonHive', group));
  });

  it.each([
    ['an unknown field', { org_id: TENANTS.nonHive.org_id }],
    ['a changed id', { id: uuidv7() }],
    ['a wrong type', { name: 7, label: 7 }],
  ])('answers 400 to a body with %s', async (_name, extra) => {
    const before = await snapshot('hive', group);
    const { create, update } = {
      create: requests(group, 'hive', { body: { ...(group.table === 'program' ? {} : { program_id: idOf('hive', 'program') }), ...group.row, ...extra } }).create,
      update: requests(group, 'hive', { body: { ...group.patch, ...extra } }).update,
    };
    expect(await answers({ create, update })).toEqual({ create: '400 invalid_request', update: '400 invalid_request' });
    expect(await snapshot('hive', group)).toEqual(before);
  });

  it('answers 400 to a malformed organization id', async () => {
    expect((await requests(group, 'hive', { orgId: 'not-a-uuid' }).list()).status).toBe(400);
  });
});

describe.each(PROGRAM_SCOPED)('$group of a program', (group) => {
  it("answers 404 to another tenant's program", async () => {
    const before = await snapshot('nonHive', group);
    const { list, create } = requests(group, 'nonHive');
    expect(await answers({ list, create })).toEqual({ list: '404 not_found', create: '404 not_found' });
    expect(await snapshot('nonHive', group)).toEqual(before);
  });

  it.each<Record<string, string>>([{ program_id: 'not-a-uuid' }, { program_id: '' }, {}])('answers 400 to the program reference %j', async (reference) => {
    const { collection } = group.create(harness.deps);
    expect((await call(collection.GET, { query: reference })).status).toBe(400);
    expect((await call(collection.POST, { body: { ...group.row, ...reference } })).status).toBe(400);
  });
});

// Like in the cost, link and run routes: such a path names nothing, and it never reaches a uuid column.
it.each(GROUPS)('answers 404 to a malformed id in the path of $group', async (group) => {
  const { read, update, remove } = requests(group, 'hive', { id: 'not-a-uuid' });
  expect(await answers({ read, update, remove })).toEqual({ read: '404 not_found', update: '404 not_found', remove: '404 not_found' });
});
