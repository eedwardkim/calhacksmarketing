import type { LinkRow, LinksTableDto } from '@waggle/contracts/dtos';
import { computeCostPerGoal } from '@waggle/metrics';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createHarness, type Harness, TENANTS } from '../programs/_shared/testing';
import { createViewHandlers } from './handlers';
import { AT, createProgram } from './testing';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const rowOf = (table: LinksTableDto, key: string) => table.rows.find((row) => row.id === key || row.row_kind === key) as LinkRow;
const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

describe('click counts', () => {
  it('adds up days and sources, keeps the two origins apart and leaves carry and unknown hits out', async () => {
    const program = await createProgram(harness);
    const edge = { source_bucket_id: program.bucket.alpha, placement_ref_id: (await program.link('alpha')).id };
    const origin = { source_bucket_id: program.bucket.alpha, placement_ref_id: (await program.link('alpha')).id, click_origin: 'origin_arrival' };
    await program.clicks({ ...edge, edge_clicks: 60, unknown_ref_hits: 9 });
    await program.clicks({ ...edge, edge_clicks: 40, day: '2026-10-02' });
    await program.clicks({ ...edge, click_origin: 'none', carry_hits: 5, provenance: 'first_party' });
    await program.clicks({ ...origin, origin_arrivals: 30, carry_hits: 2, provenance: 'origin_measured' });
    await program.clicks({ ...origin, origin_arrivals: 10, provenance: 'client_supplied' });

    const table = await program.links();
    const counts = (key: string) => {
      const { click_origin_mode, edge_clicks, origin_arrivals, carry_hits } = rowOf(table, key);
      return [click_origin_mode, edge_clicks, origin_arrivals, carry_hits];
    };
    expect(counts(edge.placement_ref_id)).toEqual(['edge', 100, 0, 5]);
    expect(counts(origin.placement_ref_id)).toEqual(['origin', 0, 40, 2]);
    for (const key of [program.bucket.alpha, 'total']) expect(counts(key)).toEqual(['mixed', 100, 40, 7]);
    expect(rowOf(table, origin.placement_ref_id).provenance).toEqual(['origin_measured', 'client_supplied']);
  });

  it('shows platform data until its limit and nothing of it afterwards', async () => {
    const program = await createProgram(harness);
    const ofBucket = (source_bucket_id: string) => ({ source_bucket_id, provenance: 'linkedin_api' });
    await program.clicks({ ...ofBucket(program.bucket.alpha), edge_clicks: 7, delete_by: daysFromNow(1) });
    await program.clicks({ ...ofBucket(program.bucket.beta), edge_clicks: 5000, shared_touches: 3, delete_by: daysFromNow(-1) });

    const table = await program.links();
    expect(rowOf(table, program.bucket.alpha)).toMatchObject({ edge_clicks: 7, provenance: ['linkedin_api'] });
    expect(rowOf(table, program.bucket.beta)).toMatchObject({ edge_clicks: 0, shared_touches: 0, click_origin_mode: 'none', provenance: ['first_party'] });
    expect(rowOf(table, 'total').edge_clicks).toBe(7);
  });
});

describe('attributed conversions', () => {
  it('gives each conversion to one row per view, and what no link explains to the computed rows', async () => {
    const program = await createProgram(harness);
    const [alpha, beta] = [await program.link('alpha'), await program.link('beta')];
    await program.convert({ count: 3, touches: [{ link: alpha.id, hours: 5 }, { link: beta.id, hours: 1 }] });
    await program.convert({ count: 1, touches: [{ link: beta.id, hours: 30 * 24 + 1 }] }); // outside the window
    await program.convert({ count: 1, touches: [{ link: beta.id, hours: 1, nurture: true }] }); // first touch only
    await program.convert({ count: 2, touches: [{ hours: 1, utm: { source: 'forum', medium: 'post' }, origin: 'none' }] });
    await program.convert({ count: 1, touches: [{ link: alpha.id, hours: 1, relay: true }] });
    await program.convert({ count: 1 });
    await program.convert({ count: 6, state: 'withdrawn', touches: [{ link: alpha.id, hours: 1 }] });

    expect(rowOf(await program.links(), 'total')).toMatchObject({ first_touch_conversions: null, last_touch_conversions: null });
    const run = await program.attribute();
    const table = await program.links();
    expect(table).toMatchObject({ attribution_run_id: run, window_days: 30, goal_stage_key: 'ordered' });
    const counts = [alpha.id, beta.id, 'unregistered_link', 'site_origin_unknown', 'unattributed', 'total'].map((key) => {
      const { first_touch_conversions, last_touch_conversions } = rowOf(table, key);
      return [first_touch_conversions, last_touch_conversions];
    });
    expect(counts).toEqual([[3, 0], [1, 3], [2, 2], [1, 1], [2, 3], [9, 9]]);
    expect(rowOf(table, 'unregistered_link').label).toMatch(/forum.*post/);

    // The next run takes the place of the last one; its credits are not added to them.
    const second = await program.attribute(60);
    const later = await program.links();
    expect(later).toMatchObject({ attribution_run_id: second, window_days: 60 });
    expect(rowOf(later, beta.id)).toMatchObject({ first_touch_conversions: 2, last_touch_conversions: 4 });
    expect(rowOf(later, 'total')).toMatchObject({ first_touch_conversions: 9, last_touch_conversions: 9 });
  });

  it('shows an unregistered visit as a row and never as a bucket or a link', async () => {
    const program = await createProgram(harness);
    await program.convert({ count: 1, touches: [{ hours: 1, utm: { source: 'forum', medium: 'post' } }] });
    await program.attribute();
    const { rows } = await program.links();
    expect(rows.filter(({ row_kind }) => row_kind === 'source_bucket')).toHaveLength(3);
    expect(rows.filter(({ row_kind }) => row_kind === 'placement_ref')).toHaveLength(0);
    expect(rows.slice(-3).map(({ row_kind, id }) => [row_kind, id])).toEqual([['unregistered_link', null], ['unattributed', null], ['total', null]]);
  });
});

describe('goal', () => {
  it('is the primary goal unless another stage is named, and counts each instance of a repeatable one', async () => {
    const program = await createProgram(harness);
    const link = await program.link('alpha');
    const touches = [{ link: link.id, hours: 1 }];
    await program.convert({ stage: 'started', count: 5, touches });
    await program.convert({ stage: 'ordered', count: 2, instances: 3, touches });
    await program.convert({ stage: 'attended', count: 1, touches });
    await program.convert({ stage: 'signed_up', count: 9, touches });
    await program.attribute();

    const shown = async (goal?: string) => {
      const table = await program.links(goal);
      const { started_conversions, last_touch_conversions } = rowOf(table, link.id);
      return [table.goal_stage_key, started_conversions, last_touch_conversions];
    };
    expect(await shown()).toEqual(['ordered', 5, 6]);
    expect(await shown('ordered')).toEqual(['ordered', 5, 6]);
    expect(await shown('attended')).toEqual(['attended', 5, 1]);
    expect((await shown('started'))[2]).toBe(5);
    expect((await program.links()).goal_options.map(({ stage_key }) => stage_key)).toEqual(['started', 'ordered', 'attended']);
  });

  it.each([
    ['unknown', 'no_such_stage'],
    ['known to another tenant only', TENANTS.nonHive.tables.find(({ table }) => table === 'program_stage')?.rows[0]?.key as string],
  ])('is refused when it is %s', async (_, goal) => {
    const program = await createProgram(harness);
    const link = await program.link('alpha');
    const { links, link: inspector, overview } = createViewHandlers(harness.deps);
    const responses = [
      await call(links.GET, { caller: program.caller, query: { program_id: program.id, goal } }),
      await call(overview.GET, { caller: program.caller, query: { program_id: program.id, goal } }),
      await call(inspector.GET, { caller: program.caller, id: link.id, query: { goal } }),
    ];
    for (const { status, body } of responses) {
      expect(status).toBe(422);
      expect(body.error.code).toBe('unknown_goal');
      expect(JSON.stringify(body)).not.toContain(goal);
    }
  });
});

describe('cost', () => {
  /** alpha has 4 goals and costs 1000, beta has 6 goals and no cost, gamma has neither. */
  async function costed() {
    const program = await createProgram(harness);
    const [alpha, beta] = [await program.link('alpha'), await program.link('beta')];
    await program.convert({ count: 4, touches: [{ link: alpha.id, hours: 1 }] });
    await program.convert({ count: 6, touches: [{ link: beta.id, hours: 1 }] });
    await program.attribute();
    const before = await program.links();
    await program.cost({ scope_kind: 'placement_ref', placement_ref_id: alpha.id, cash_cents: 1000 });
    await program.cost({ scope_kind: 'shared_overhead', drop_key: 'tooling', cash_cents: 77_700 });
    await program.cost({ scope_kind: 'source_bucket', source_bucket_id: program.bucket.beta, cash_cents: 88_800, status: 'superseded' });
    return { program, alpha, beta, before, after: await program.links() };
  }

  it('is unavailable without an entry and never includes overhead or superseded entries', async () => {
    const { program, alpha, beta, before, after } = await costed();
    for (const row of before.rows) expect(row).toMatchObject({ cost_status: 'uncosted', cash_cents: null, loaded_cents: null });
    for (const key of [alpha.id, program.bucket.alpha]) expect(rowOf(after, key)).toMatchObject({ cost_status: 'actual', loaded_cents: 1000 });
    for (const key of [beta.id, program.bucket.beta]) expect(rowOf(after, key)).toMatchObject({ cost_status: 'uncosted', loaded_cents: null });
    expect(rowOf(after, 'total')).toMatchObject({ cost_status: 'actual', loaded_cents: 1000, partial_cost: true });
    expect((await program.overview()).cost).toMatchObject({ status: 'actual', loaded_cents: 78_700, partial_cost: true });
  });

  it('lets the total cost per goal be computed from the costed buckets alone', async () => {
    const { after } = await costed();
    const buckets = after.rows.filter(({ row_kind }) => row_kind === 'source_bucket').map((row) => ({
      goals: row.last_touch_conversions ?? 0,
      cost: row.loaded_cents === null || row.cash_cents === null
        ? { status: 'uncosted' as const, cash_cents: null, labor_cents: null, in_kind_cents: null, loaded_cents: null, currency: null, partial_cost: false, actual_partial: false as const }
        : { status: 'actual' as const, cash_cents: row.cash_cents, labor_cents: 0, in_kind_cents: 0, loaded_cents: row.loaded_cents, currency: after.currency, partial_cost: false, actual_partial: false },
    }));
    const total = computeCostPerGoal({ basis: 'loaded', buckets });
    expect(total).toEqual({ cents_per_goal: 250, costed_buckets: 1, total_buckets: 3, label: '(1 of 3 buckets costed)' }); // not 1000 / 10
    expect(rowOf(after, 'total').loaded_cents).toBe(1000);
  });

  it('keeps an explicit zero as a measured zero', async () => {
    const program = await createProgram(harness, { tenant: 'nonHive' });
    await program.cost({ scope_kind: 'source_bucket', source_bucket_id: program.bucket.gamma, cash_cents: 0 });
    const table = await program.links();
    expect(table.currency).toBe('EUR');
    for (const key of [program.bucket.gamma, 'total']) expect(rowOf(table, key)).toMatchObject({ cost_status: 'actual', cash_cents: 0, loaded_cents: 0 });
    expect(rowOf(table, program.bucket.alpha).loaded_cents).toBeNull();
  });
});

describe('a connection of the whole organization', () => {
  const SYNCED = '2026-10-05T08:00:00.000Z';
  const EARLIER = '2026-10-04T08:00:00.000Z';
  /** What the total row and the inspector say about where conversions come from and how fresh they are. */
  async function said(program: Awaited<ReturnType<typeof createProgram>>, linkId: string) {
    return { provenance: rowOf(await program.links(), 'total').provenance, synced: (await program.inspect(linkId)).last_conversion_sync_at };
  }

  it.each(['hive', 'nonHive'] as const)('speaks for a program of %s that has none of its own', async (tenant) => {
    const program = await createProgram(harness, { tenant });
    const link = await program.link('alpha');
    await program.convert({ count: 1, touches: [{ link: link.id, hours: 1 }] });
    await program.attribute();
    await harness.sql(program.orgId, `update connection set status = 'disabled' where id = $1`, [program.connectionId]);
    const feed = await program.orgWideConnection('client_supplied', { last_sync_at: SYNCED });
    try {
      expect(await said(program, link.id)).toEqual({ provenance: ['client_supplied'], synced: SYNCED });
    } finally {
      await feed.remove();
    }
  });

  it('adds to what the connection of the program says', async () => {
    const program = await createProgram(harness);
    const link = await program.link('alpha');
    await program.convert({ count: 1, touches: [{ link: link.id, hours: 1 }] });
    await program.attribute();
    await harness.sql(program.orgId, 'update connection set last_sync_at = $2 where id = $1', [program.connectionId, EARLIER]);
    const feed = await program.orgWideConnection('client_supplied', { last_sync_at: SYNCED });
    try {
      expect(await said(program, link.id)).toEqual({ provenance: ['first_party', 'client_supplied'], synced: SYNCED });
    } finally {
      await feed.remove();
    }
  });

  it('says nothing once it is disabled, or when it belongs to another organization or another program', async () => {
    const [program, sibling, foreign] = [await createProgram(harness), await createProgram(harness), await createProgram(harness, { tenant: 'nonHive' })];
    const link = await program.link('alpha');
    await program.convert({ count: 1, touches: [{ link: link.id, hours: 1 }] });
    await program.attribute();
    await harness.sql(program.orgId, `update connection set status = 'disabled' where id = $1`, [program.connectionId]);
    const others = [
      await program.orgWideConnection('client_supplied', { last_sync_at: SYNCED, status: 'disabled' }),
      await foreign.orgWideConnection('client_supplied', { last_sync_at: SYNCED }),
      await sibling.orgWideConnection('client_supplied', { last_sync_at: SYNCED, program_id: sibling.id }),
    ];
    try {
      expect(await said(program, link.id)).toEqual({ provenance: ['first_party'], synced: null });
    } finally {
      for (const other of others) await other.remove();
    }
  });
});

it('lists the links of the requested program only', async () => {
  const [program, other] = [await createProgram(harness), await createProgram(harness)];
  const [mine, theirs] = [await program.link('alpha'), await other.link('alpha')];
  await other.clicks({ source_bucket_id: other.bucket.alpha, edge_clicks: 9 });
  await other.convert({ count: 9, touches: [{ link: theirs.id, hours: 1 }], at: AT });
  await other.attribute();
  await program.attribute();
  const table = await program.links();
  expect(table.rows.filter(({ row_kind }) => row_kind === 'placement_ref').map(({ id }) => id)).toEqual([mine.id]);
  expect(rowOf(table, 'total')).toMatchObject({ edge_clicks: 0, first_touch_conversions: 0, last_touch_conversions: 0 });
  expect(table.rows.some(({ id }) => id === uuidv7())).toBe(false);
});
