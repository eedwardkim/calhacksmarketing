import { BANNED_SOURCE_BUCKET_KEYS } from '@waggle/contracts/constants';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createHarness, type Harness, idOf, type TenantName, TENANTS } from '../programs/_shared/testing';
import { createSourceBucketHandlers } from './handlers';

// Roles, tenants and malformed ids: see programs/_shared/access.db.test.ts.

const ORG = TENANTS.hive.org_id;
const PROGRAM = idOf('hive', 'program');
const OTHER_PROGRAM = idOf('hive', 'program', { series_key: undefined }); // the organization's second program has no series
let harness: Harness;

beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const valid = (key: string, programId = PROGRAM) => ({ program_id: programId, key, name: 'Podcasts', channel_group: 'Audio' });

const list = (programId: string) => call(createSourceBucketHandlers(harness.deps).collection.GET, { query: { program_id: programId } });
const create = (body: unknown) => call(createSourceBucketHandlers(harness.deps).collection.POST, { body });
const read = (id: string) => call(createSourceBucketHandlers(harness.deps).item.GET, { id });
const patch = (id: string, body: unknown) => call(createSourceBucketHandlers(harness.deps).item.PATCH, { id, body });
const remove = (id: string) => call(createSourceBucketHandlers(harness.deps).item.DELETE, { id });
const keys = async () => (await harness.sql<{ key: string }>(ORG, 'select key from source_bucket order by key')).map(({ key }) => key);

async function newBucket(): Promise<string> {
  const { status, body } = await create(valid(`b-${uuidv7()}`));
  expect(status).toBe(201);
  return body.id;
}

async function newCampaign(tenant: TenantName, programId: string): Promise<string> {
  const [orgId, id] = [TENANTS[tenant].org_id, uuidv7()];
  await harness.sql(
    orgId,
    `insert into campaign (org_id, id, program_id, key, name, starts_at, ends_at) values ($1, $2, $3, $4, 'Launch', '2026-10-01T00:00:00Z', '2026-10-08T00:00:00Z')`,
    [orgId, id, programId, `c-${id}`],
  );
  return id;
}

describe('source buckets', () => {
  it('can be created, read, changed and deleted', async () => {
    const { status, body } = await create(valid('lifecycle'));
    expect({ status, body }).toEqual({
      status: 201, body: { id: body.id, ...valid('lifecycle'), default_campaign_id: null, sort_order: 0, is_nurture_default: false },
    });
    expect((await list(PROGRAM)).body.items).toContainEqual(body);

    const change = { name: 'Audio ads', channel_group: 'Paid', sort_order: 7, is_nurture_default: true };
    expect(await patch(body.id, change)).toMatchObject({ status: 200, body: { ...body, ...change } });
    expect((await read(body.id)).body).toEqual({ ...body, ...change });

    expect(await remove(body.id)).toMatchObject({ status: 204, body: null });
    expect((await read(body.id)).status).toBe(404);
  });

  it('have a unique key inside their program', async () => {
    expect((await create(valid('unique'))).status).toBe(201);
    expect((await create(valid('unique'))).status).toBe(409);
    expect((await create(valid('unique', OTHER_PROGRAM))).status).toBe(201);
    expect((await list(OTHER_PROGRAM)).body.items.map((item: { key: string }) => item.key)).toEqual(['unique']);
  });

  it('cannot be deleted while a link uses them', async () => {
    const id = idOf('hive', 'source_bucket', { key: 'campus_flyers' });
    expect(await remove(id)).toMatchObject({ status: 409, body: { error: { code: 'in_use' } } });
    expect((await read(id)).status).toBe(200);
  });
});

describe('computed rows', () => {
  it('are the four that V3 §2.2 names', () => {
    expect([...BANNED_SOURCE_BUCKET_KEYS].sort()).toEqual(['direct', 'site_origin_unknown', 'unattributed', 'unregistered_link']);
  });

  it.each(BANNED_SOURCE_BUCKET_KEYS)('%s cannot be created', async (key) => {
    const before = await keys();
    expect(await create(valid(key))).toMatchObject({ status: 422, body: { error: { code: 'computed_row_key' } } });
    expect(await keys()).toEqual(before);
  });

  it.each(['Unattributed', 'DIRECT', ' direct', 'direct ', 'unregistered-link', 'site-origin_unknown', 'unregistered link', 'unattributed\n'])(
    '%j does not get past the check either', async (key) => {
      const before = await keys();
      const { status } = await create(valid(key));
      expect([400, 422]).toContain(status);
      expect(await keys()).toEqual(before);
    },
  );

  it.each([...BANNED_SOURCE_BUCKET_KEYS, 'unregistered-link'])('no bucket can be renamed to %s', async (key) => {
    const id = await newBucket();
    const before = await keys();
    const { status } = await patch(id, { key });
    expect([400, 422]).toContain(status);
    expect(await keys()).toEqual(before);
  });

  it('do not block a key that only contains one of the names', async () => {
    expect((await create(valid('direct_mail'))).status).toBe(201);
  });

  it.each(['Posters', 'two words', '', '_posters', 'x'.repeat(65), 'café'])('the key %j is refused for its format', async (key) => {
    const { status } = await create(valid(key));
    expect([400, 422]).toContain(status);
  });
});

describe('the default campaign', () => {
  it('can be set and cleared again', async () => {
    const [id, campaignId] = [await newBucket(), await newCampaign('hive', PROGRAM)];
    expect(await patch(id, { default_campaign_id: campaignId })).toMatchObject({ status: 200, body: { default_campaign_id: campaignId } });
    expect(await patch(id, { default_campaign_id: null })).toMatchObject({ status: 200, body: { default_campaign_id: null } });
  });

  it.each([
    ['another program', () => newCampaign('hive', OTHER_PROGRAM)],
    ['another tenant', () => newCampaign('nonHive', idOf('nonHive', 'program'))],
    ['nobody', () => Promise.resolve(uuidv7())],
  ])('cannot belong to %s', async (_name, arrange) => {
    const [id, campaignId] = [await newBucket(), await arrange()];
    expect(await patch(id, { default_campaign_id: campaignId })).toMatchObject({ status: 422, body: { error: { code: 'invalid_reference' } } });
    expect((await create({ ...valid('foreign_campaign'), default_campaign_id: campaignId })).status).toBe(422);
    expect((await read(id)).body.default_campaign_id).toBeNull();
    expect(await keys()).not.toContain('foreign_campaign');
  });
});
