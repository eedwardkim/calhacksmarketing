import type { LinkInspectorDto } from '@waggle/contracts/dtos';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { target } from '../links/testing';
import { createLinkHandlers } from '../links/handlers';
import { call, createHarness, type Harness } from '../programs/_shared/testing';
import { createProgram, type TestProgram } from './testing';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const patch = async (program: TestProgram, id: string, body: Record<string, unknown>) =>
  expect((await call(createLinkHandlers(harness.deps).item.PATCH, { caller: program.caller, id, body })).status).toBe(200);
const retire = async (program: TestProgram, id: string) =>
  expect((await call(createLinkHandlers(harness.deps).item.DELETE, { caller: program.caller, id })).status).toBe(204);

const countsOf = ({ funnel }: LinkInspectorDto) => funnel.map(({ stage_key, count }) => [stage_key, count]);

describe('the address of a link', () => {
  it.each([
    { published_form: 'wrapped', wrapped: true, direct: false },
    { published_form: 'direct', wrapped: false, direct: true },
    { published_form: 'both', wrapped: true, direct: true },
  ])('$published_form', async ({ published_form, wrapped, direct }) => {
    const program = await createProgram(harness);
    const link = await program.link('alpha', { published_form });
    const inspector = await program.inspect(link.id);
    expect(inspector.short_url).toBe(wrapped ? `https://hive-demo.example.invalid/${link.ref_code}` : null);
    expect(inspector.direct_url).toBe(direct ? `https://origin.example.invalid/r/${link.ref_code}` : null);
    expect(inspector.destination_url).toBe('https://origin.example.invalid/apply');
    expect(inspector.row).toMatchObject({ row_kind: 'placement_ref', id: link.id, ref_code: link.ref_code, published_form });
  });

  it('is gone after the link was retired, but its history and note are not', async () => {
    const program = await createProgram(harness);
    const link = await program.link('alpha', { manual_note: 'Hung up next to the door' });
    await retire(program, link.id);
    const inspector = await program.inspect(link.id);
    expect(inspector).toMatchObject({ short_url: null, manual_note: 'Hung up next to the door', row: { status: 'retired', ref_code: link.ref_code } });
    expect(inspector.link_versions).toHaveLength(1);
    expect(inspector.link_versions[0]?.effective_to).not.toBeNull();
  });
});

it('shows the labels of the tags, the note as typed and the versions from new to old', async () => {
  const program = await createProgram(harness);
  const tag = async (dimension: string, slug: string, label: string) => {
    const id = uuidv7();
    await program.insert('program_tag', { id, program_id: program.id, dimension, slug, label });
    return id;
  };
  const [angle_tag_id, format_tag_id] = [await tag('angle', 'price', 'Price'), await tag('format', 'poster', 'Poster')];
  const link = await program.link('alpha', { angle_tag_id, format_tag_id, manual_note: 'Synthetic <b>note</b>' });
  await patch(program, link.id, { schedule_json: { open: target('hive', '/apply/second'), pre_open: target('hive', '/apply/second') } });

  const inspector = await program.inspect(link.id);
  expect(inspector).toMatchObject({ angle_tag: 'Price', format_tag: 'Poster', manual_note: 'Synthetic <b>note</b>' });
  expect(inspector.link_versions.map(({ version, destination_url, effective_to }) => [version, destination_url, effective_to === null])).toEqual([
    [2, 'https://origin.example.invalid/apply/second', true], [1, 'https://origin.example.invalid/apply', false],
  ]);
  expect(inspector.link_versions[1]?.effective_to).toBe(inspector.link_versions[0]?.effective_from);
  expect(inspector.destination_url).toBe('https://origin.example.invalid/apply/second');
});

describe('last click and last conversion sync', () => {
  const event = (program: TestProgram, ref_code: string, occurred_at: string, extra: Record<string, unknown> = {}) =>
    program.insert('event', {
      id: uuidv7(), occurred_at, event_id: uuidv7(), event_type: 'arrival', schema_version: 1, program_id: program.id, click_origin: 'origin_arrival',
      traffic_class: 'human', ref_code, payload_json: {}, provenance: 'origin_measured', ...extra,
    });

  it('are two separate moments', async () => {
    const program = await createProgram(harness);
    const link = await program.link('alpha');
    expect(await program.inspect(link.id)).toMatchObject({ last_click_at: null, last_conversion_sync_at: null });

    await event(program, link.ref_code, '2026-10-02T10:00:00Z');
    expect(await program.inspect(link.id)).toMatchObject({ last_click_at: '2026-10-02T10:00:00.000Z', last_conversion_sync_at: null });

    await harness.sql(program.orgId, `update connection set last_sync_at = '2026-10-05T08:00:00Z' where id = $1`, [program.connectionId]);
    expect(await program.inspect(link.id)).toMatchObject({
      last_click_at: '2026-10-02T10:00:00.000Z', last_conversion_sync_at: '2026-10-05T08:00:00.000Z',
    });
  });

  it('a click is one that the click columns count too: no carry, no machine, no other event or link', async () => {
    const program = await createProgram(harness);
    const [link, sibling] = [await program.link('alpha'), await program.link('alpha')];
    await event(program, link.ref_code, '2026-10-02T10:00:00Z', { traffic_class: 'unknown' });
    await event(program, link.ref_code, '2026-10-03T10:00:00Z', { carry: true, click_id: 'a1b2c3d4e5f6' });
    for (const traffic_class of ['bot', 'preview', 'prefetch']) await event(program, link.ref_code, '2026-10-04T10:00:00Z', { traffic_class });
    await event(program, link.ref_code, '2026-10-05T10:00:00Z', { event_type: 'touch.bound' });
    await event(program, sibling.ref_code, '2026-10-06T10:00:00Z');
    expect((await program.inspect(link.id)).last_click_at).toBe('2026-10-02T10:00:00.000Z');
    expect((await program.inspect(program.bucket.alpha)).last_click_at).toBe('2026-10-06T10:00:00.000Z');
    expect((await program.inspect(program.bucket.beta)).last_click_at).toBeNull();
  });
});

describe('the funnel of a link', () => {
  it('counts last-touch conversions of every stage, however few, and is unavailable before the first run', async () => {
    const program = await createProgram(harness);
    const [link, other] = [await program.link('alpha'), await program.link('beta')];
    const [first, last] = [{ link: other.id, hours: 5 }, { link: link.id, hours: 1 }];
    await program.convert({ stage: 'started', count: 4, touches: [first, last] });
    await program.convert({ stage: 'ordered', count: 1, touches: [first, last] });
    await program.convert({ stage: 'ordered', count: 2, touches: [last, { link: other.id, hours: 0.5 }] });
    expect(countsOf(await program.inspect(link.id))).toEqual([['started', null], ['ordered', null], ['attended', null]]);

    await program.attribute();
    const inspector = await program.inspect(link.id);
    // An operational view: it is exempt from the suppression of small groups (V3 §6).
    expect(countsOf(inspector)).toEqual([['started', 4], ['ordered', 1], ['attended', 0]]);
    expect(inspector.funnel[1]?.rate_from_previous).toBe(0.25);
    expect(inspector.row).toMatchObject({ first_touch_conversions: 2, last_touch_conversions: 1 });
    expect((await program.inspect(link.id, 'started')).row).toMatchObject({ first_touch_conversions: 0, last_touch_conversions: 4 });
  });
});

describe('a source bucket', () => {
  it('has the address of its default link and the numbers of all its links', async () => {
    const program = await createProgram(harness);
    const [child, main] = [await program.link('alpha'), await program.link('alpha', { is_universal_default: true, label: 'Default' })];
    await program.convert({ count: 2, touches: [{ link: child.id, hours: 1 }] });
    await program.convert({ count: 3, touches: [{ link: main.id, hours: 1 }] });
    await program.attribute();
    const inspector = await program.inspect(program.bucket.alpha);
    expect(inspector.row).toMatchObject({ row_kind: 'source_bucket', ref_code: main.ref_code, last_touch_conversions: 5 });
    expect(inspector.short_url).toMatch(new RegExp(`/${main.ref_code}$`));
    expect(countsOf(inspector)).toContainEqual(['ordered', 5]);
  });

  it('has no address of its own without a default link', async () => {
    const program = await createProgram(harness);
    await program.link('alpha');
    expect(await program.inspect(program.bucket.alpha)).toMatchObject({
      short_url: null, direct_url: null, destination_url: null, link_versions: [], row: { ref_code: null },
    });
  });
});

describe('cost', () => {
  const PRESET = { entry_kind: 'preset', drop_key: 'october' };

  it('is broken down into its parts', async () => {
    const program = await createProgram(harness);
    const link = await program.link('alpha');
    await program.cost({ scope_kind: 'placement_ref', placement_ref_id: link.id, cash_cents: 1000, labor_minutes: 7, labor_rate_cents_snapshot: 90, in_kind_cents: 50 });
    expect((await program.inspect(link.id)).cost).toEqual({
      status: 'actual', cash_cents: 1000, labor_cents: 11, in_kind_cents: 50, loaded_cents: 1061, currency: 'USD', partial_cost: false, actual_partial: false,
    });
  });

  it.each([
    { name: 'a carve-out takes its share out of the preset', extra: { allocation_mode: 'carve_out' }, loaded: 10_000, partial: true },
    { name: 'an addition comes on top', extra: { allocation_mode: 'additive' }, loaded: 13_000, partial: false },
    { name: 'a replacement takes the place of the preset', extra: { allocation_mode: 'additive', replaces_preset: true }, loaded: 3000, partial: false },
  ])('$name', async ({ extra, loaded, partial }) => {
    const program = await createProgram(harness);
    const link = await program.link('alpha');
    await program.cost({ ...PRESET, scope_kind: 'source_bucket', source_bucket_id: program.bucket.alpha, cash_cents: 10_000 });
    await program.cost({ scope_kind: 'placement_ref', placement_ref_id: link.id, drop_key: 'october', cash_cents: 3000, ...extra });
    const { cost, row } = await program.inspect(program.bucket.alpha);
    expect(cost).toMatchObject({ loaded_cents: loaded, actual_partial: partial });
    expect(row).toMatchObject({ loaded_cents: loaded, actual_partial: partial }); // the drawer never contradicts its row
    expect((await program.inspect(link.id)).cost).toMatchObject({ loaded_cents: 3000, actual_partial: false });
  });

  it('is unavailable without an entry', async () => {
    const program = await createProgram(harness, { tenant: 'nonHive' });
    const link = await program.link('alpha');
    expect((await program.inspect(link.id)).cost).toMatchObject({ status: 'uncosted', cash_cents: null, loaded_cents: null });
  });
});
