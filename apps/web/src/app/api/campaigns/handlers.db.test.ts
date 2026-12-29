import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createHarness, type Harness, idOf, TENANTS } from '../programs/_shared/testing';
import { createCampaignHandlers } from './handlers';

// Roles, tenants and malformed ids: see programs/_shared/access.db.test.ts.

const ORG = TENANTS.hive.org_id;
const PROGRAM = idOf('hive', 'program');
const OTHER_PROGRAM = idOf('hive', 'program', { series_key: undefined }); // the organization's second program has no series
const BUCKET = idOf('hive', 'source_bucket', { key: 'linkedin' });
let harness: Harness;

beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const period = { starts_at: '2026-10-01T00:00:00.000Z', ends_at: '2026-10-08T00:00:00.000Z' };
const valid = (key: string, programId = PROGRAM) => ({ program_id: programId, key, name: 'Deadline week', ...period });

const list = (programId: string) => call(createCampaignHandlers(harness.deps).collection.GET, { query: { program_id: programId } });
const create = (body: unknown) => call(createCampaignHandlers(harness.deps).collection.POST, { body });
const read = (id: string) => call(createCampaignHandlers(harness.deps).item.GET, { id });
const patch = (id: string, body: unknown) => call(createCampaignHandlers(harness.deps).item.PATCH, { id, body });
const remove = (id: string) => call(createCampaignHandlers(harness.deps).item.DELETE, { id });

async function newCampaign(key: string): Promise<string> {
  const { status, body } = await create(valid(key));
  expect(status).toBe(201);
  return body.id;
}

describe('campaigns', () => {
  it('can be created, read, changed and deleted', async () => {
    const { status, body } = await create(valid('lifecycle'));
    expect({ status, body }).toEqual({ status: 201, body: { id: body.id, ...valid('lifecycle'), status: 'active' } });
    expect((await read(body.id)).body).toEqual(body);

    const change = { name: 'Final week', ends_at: '2026-10-09T12:00:00.000Z', status: 'retired' };
    expect(await patch(body.id, change)).toMatchObject({ status: 200, body: { ...body, ...change } });
    expect((await read(body.id)).body).toEqual({ ...body, ...change });

    expect(await remove(body.id)).toMatchObject({ status: 204, body: null });
    expect((await read(body.id)).status).toBe(404);
  });

  it('are listed for their own program only', async () => {
    const id = await newCampaign('listed');
    const other = (await create(valid('listed', OTHER_PROGRAM))).body.id; // the same key is free in another program
    const ids = async (programId: string) => (await list(programId)).body.items.map((item: { id: string }) => item.id);
    expect(await ids(PROGRAM)).toContain(id);
    expect(await ids(OTHER_PROGRAM)).toEqual([other]);
  });

  it('have a unique key inside their program', async () => {
    await newCampaign('unique');
    expect((await create(valid('unique'))).status).toBe(409);
    expect(await harness.sql(ORG, `select 1 from campaign where key = 'unique'`)).toHaveLength(1);
  });

  it('cannot move to another program', async () => {
    const id = await newCampaign('stays');
    expect((await patch(id, { program_id: OTHER_PROGRAM })).status).toBe(400);
    expect((await read(id)).body.program_id).toBe(PROGRAM);
  });

  it('store the instant of a time with an offset', async () => {
    const { status, body } = await create({ ...valid('offset'), starts_at: '2026-10-01T00:00:00+02:00' });
    expect({ status, starts_at: body.starts_at }).toEqual({ status: 201, starts_at: '2026-09-30T22:00:00.000Z' });
  });

  it('may start and end at the same moment', async () => {
    expect((await create({ ...valid('moment'), ends_at: period.starts_at })).status).toBe(201);
  });

  it('cannot end before they start', async () => {
    expect((await create({ ...valid('reversed'), ends_at: '2026-09-30T00:00:00Z' })).status).toBe(422);
    const id = await newCampaign('to_be_reversed');
    expect((await patch(id, { ends_at: '2026-09-30T00:00:00Z' })).status).toBe(422);
    expect((await patch(id, { starts_at: '2026-10-09T00:00:00Z' })).status).toBe(422);
    expect((await read(id)).body).toMatchObject(period);
    expect(await harness.sql(ORG, `select 1 from campaign where key = 'reversed'`)).toEqual([]);
  });

  it.each([{ starts_at: '2026-10-01T00:00:00' }, { ends_at: '2026-10-08' }, { name: ' ' }, { status: 'paused' }])('answer 400 to %j', async (body) => {
    const id = await newCampaign(`invalid-${uuidv7()}`);
    expect((await patch(id, body)).status).toBe(400);
    expect((await create({ ...valid('invalid'), ...body })).status).toBe(400);
  });
});

describe('a campaign in use', () => {
  const byBucket = (id: string) => harness.sql(ORG, 'update source_bucket set default_campaign_id = $1 where id = $2', [id, BUCKET]);
  // Retired, because an active link would also need an active short binding.
  const byLink = (id: string) =>
    harness.sql(
      ORG,
      `insert into placement_ref (org_id, id, program_id, source_bucket_id, campaign_id, ref_code, label, is_universal_default, published_form, destination_id, status, retired_at)
       values ($1, $2, $3, $4, $5, 'ABCDEF1', 'Poster', false, 'wrapped', $6, 'retired', now())`,
      [ORG, uuidv7(), PROGRAM, BUCKET, id, idOf('hive', 'destination')],
    );
  const byCost = (id: string) =>
    harness.sql(
      ORG,
      `insert into cost_entry (org_id, id, program_id, scope_kind, campaign_id, period_start, period_end, entry_kind, allocation_mode, cash_cents, labor_minutes, currency, provenance)
       values ($1, $2, $3, 'campaign', $4, '2026-10-01', '2026-10-02', 'actual', 'additive', 100, 0, 'USD', 'first_party')`,
      [ORG, uuidv7(), PROGRAM, id],
    );

  it.each([['a source bucket', byBucket], ['a link', byLink], ['a cost', byCost]])('by %s cannot be deleted', async (_name, use) => {
    const id = await newCampaign(`used-${uuidv7()}`);
    await use(id);
    expect(await remove(id)).toMatchObject({ status: 409, body: { error: { code: 'in_use' } } });
    expect((await read(id)).status).toBe(200);
  });
});
