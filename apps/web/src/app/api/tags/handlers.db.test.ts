import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createHarness, type Harness, idOf, TENANTS } from '../programs/_shared/testing';
import { createTagHandlers } from './handlers';

// Roles, tenants and malformed ids: see programs/_shared/access.db.test.ts.

const ORG = TENANTS.hive.org_id;
const PROGRAM = idOf('hive', 'program');
const OTHER_PROGRAM = idOf('hive', 'program', { series_key: undefined }); // the organization's second program has no series
let harness: Harness;

beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const valid = (slug: string, dimension = 'angle', programId = PROGRAM) => ({ program_id: programId, dimension, slug, label: 'Early access' });

const list = (programId: string) => call(createTagHandlers(harness.deps).collection.GET, { query: { program_id: programId } });
const create = (body: unknown) => call(createTagHandlers(harness.deps).collection.POST, { body });
const read = (id: string) => call(createTagHandlers(harness.deps).item.GET, { id });
const patch = (id: string, body: unknown) => call(createTagHandlers(harness.deps).item.PATCH, { id, body });
const remove = (id: string) => call(createTagHandlers(harness.deps).item.DELETE, { id });
const countTags = async () => (await harness.sql<{ n: number }>(ORG, 'select count(*)::int as n from program_tag'))[0]?.n;

async function newTag(dimension = 'angle'): Promise<string> {
  const { status, body } = await create(valid(`t-${uuidv7()}`, dimension));
  expect(status).toBe(201);
  return body.id;
}

describe('tags', () => {
  it.each(['angle', 'format'])('of kind %s can be created, read, changed and deleted', async (dimension) => {
    const { status, body } = await create(valid('lifecycle', dimension));
    expect({ status, body }).toEqual({ status: 201, body: { id: body.id, ...valid('lifecycle', dimension), status: 'active' } });
    expect((await list(PROGRAM)).body.items).toContainEqual(body);

    const change = { label: 'Early bird', status: 'deprecated' };
    expect(await patch(body.id, change)).toMatchObject({ status: 200, body: { ...body, ...change } });
    expect((await read(body.id)).body).toEqual({ ...body, ...change });

    expect(await remove(body.id)).toMatchObject({ status: 204, body: null });
    expect((await read(body.id)).status).toBe(404);
  });

  it.each(['audience', 'Angle', 'campaign', '', null])('of kind %j are refused', async (dimension) => {
    const before = await countTags();
    expect((await create({ ...valid('other-kind'), dimension })).status).toBe(400);
    expect(await countTags()).toBe(before);
  });

  it.each([{ note: 'text' }, { description: 'text' }, { value: 'text' }, { metadata: { text: 'text' } }])('carry no other text, such as %j', async (extra) => {
    const id = await newTag();
    const before = await countTags();
    expect((await create({ ...valid('extra'), ...extra })).status).toBe(400);
    expect((await patch(id, { label: 'Changed', ...extra })).status).toBe(400);
    expect(await countTags()).toBe(before);
    expect((await read(id)).body.label).toBe('Early access');
  });

  it.each(['Early access', 'early_ACCESS', 'early access!', '', '-', 'x'.repeat(300), 'a\nb'])('need a key, not the free text %j', async (slug) => {
    expect((await create({ ...valid('x'), slug })).status).toBe(400);
  });

  it('have a unique key inside their program and kind', async () => {
    expect((await create(valid('unique'))).status).toBe(201);
    expect((await create(valid('unique'))).status).toBe(409);
    expect((await create(valid('unique', 'format'))).status).toBe(201);
    expect((await create(valid('unique', 'angle', OTHER_PROGRAM))).status).toBe(201);
    expect((await list(OTHER_PROGRAM)).body.items).toHaveLength(1);
  });
});

describe('a tag in use', () => {
  // Retired, because an active link would also need an active short binding.
  const useAs = (column: 'angle_tag_id' | 'format_tag_id', id: string, code: string) =>
    harness.sql(
      ORG,
      `insert into placement_ref (org_id, id, program_id, source_bucket_id, ${column}, ref_code, label, is_universal_default, published_form, destination_id, status, retired_at)
       values ($1, $2, $3, $4, $5, $6, 'Poster', false, 'wrapped', $7, 'retired', now())`,
      [ORG, uuidv7(), PROGRAM, idOf('hive', 'source_bucket'), id, code, idOf('hive', 'destination')],
    );

  it.each([
    { kind: 'angle', other: 'format', column: 'angle_tag_id', code: 'ABCDEF1' },
    { kind: 'format', other: 'angle', column: 'format_tag_id', code: 'ABCDEF2' },
  ] as const)('as $kind can be neither deleted nor turned into another kind', async ({ kind, other, column, code }) => {
    const id = await newTag(kind);
    await useAs(column, id, code);
    expect(await remove(id)).toMatchObject({ status: 409, body: { error: { code: 'in_use' } } });
    // The trigger that compares the kinds watches placement_ref only, so this route has to refuse.
    expect((await patch(id, { dimension: other })).status).toBe(400);
    expect((await read(id)).body.dimension).toBe(kind);
  });
});
