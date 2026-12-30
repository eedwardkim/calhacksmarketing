import type { OverviewDto } from '@waggle/contracts/dtos';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../programs/_shared/testing';
import { createProgram, type TestProgram } from './testing';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const MICROS = 1_000_000;
const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

/** [first touch, last touch] of a row in conversions; null means that the page does not show it. */
function shown({ attribution }: OverviewDto, label: string) {
  const row = attribution.find((candidate) => candidate.label === label);
  return [row?.first_touch_credit_micros, row?.last_touch_credit_micros].map((micros) => (typeof micros === 'number' ? micros / MICROS : micros));
}
const stepOf = ({ funnel }: OverviewDto, key: string) => funnel.find((step) => step.stage_key === key);

describe('small groups', () => {
  it('hides nine people everywhere, and shows ten', async () => {
    const program = await createProgram(harness);
    const link = await program.link('alpha');
    await program.convert({ count: 9, touches: [{ link: link.id, hours: 1 }] });
    await program.attribute();

    const hidden = await program.overview();
    expect(hidden.now.goal_conversions).toBeNull();
    expect(stepOf(hidden, 'ordered')?.count).toBeNull();
    expect(hidden.headline).not.toMatch(/\d/);
    expect(hidden.attribution.every((row) => row.first_touch_credit_micros === null && row.last_touch_credit_micros === null)).toBe(true);

    await program.convert({ count: 1, touches: [{ link: link.id, hours: 1 }] });
    await program.attribute();
    const visible = await program.overview();
    expect(visible.now.goal_conversions).toBe(10);
    expect(stepOf(visible, 'ordered')?.count).toBe(10);
    expect(visible.headline).toMatch(/Ordered.*10/);
    expect(shown(visible, 'Bucket alpha')).toEqual([10, 10]);
  });

  it('counts people, not their repeated conversions', async () => {
    const program = await createProgram(harness);
    const link = await program.link('alpha');
    await program.convert({ count: 5, instances: 3, touches: [{ link: link.id, hours: 1 }] }); // 15 conversions of 5 people
    expect((await program.overview()).now.goal_conversions).toBeNull(); // before a run no attribution total can hide it
    await program.attribute();
    const overview = await program.overview();
    expect(overview.now.goal_conversions).toBeNull();
    expect(shown(overview, 'Bucket alpha')).toEqual([null, null]);
  });

  it('hides a second row, so that the total does not give the small one away', async () => {
    const program = await createProgram(harness);
    const [alpha, beta] = [await program.link('alpha'), await program.link('beta')];
    await program.convert({ count: 4, touches: [{ link: alpha.id, hours: 1 }] });
    await program.convert({ count: 12, touches: [{ link: beta.id, hours: 1 }] });
    await program.convert({ count: 20 });
    await program.attribute();
    const overview = await program.overview();
    expect(overview.now.goal_conversions).toBe(36);
    expect(['Bucket alpha', 'Bucket beta', 'Unattributed'].map((label) => shown(overview, label))).toEqual([[null, null], [null, null], [20, 20]]);
  });
});

describe('attribution', () => {
  it('shows first and last touch side by side, flags what depends on the view, and never makes a residual a bucket', async () => {
    const program = await createProgram(harness);
    const [alpha, beta, gamma] = [await program.link('alpha'), await program.link('beta'), await program.link('gamma')];
    await program.convert({ count: 20, touches: [{ link: alpha.id, hours: 5 }] });
    await program.convert({ count: 15, touches: [{ link: alpha.id, hours: 5 }, { link: beta.id, hours: 1 }] });
    await program.convert({ count: 90, touches: [{ link: gamma.id, hours: 1 }] });
    await program.convert({ count: 11, touches: [{ hours: 1, utm: { source: 'forum', medium: 'post' } }] });
    await program.convert({ count: 12, touches: [{ link: alpha.id, hours: 1, relay: true }] });
    await program.convert({ count: 13 });
    await program.attribute();

    const overview = await program.overview();
    expect(overview.attribution.map(({ label, credit_kind, source_bucket_id }) => [label, credit_kind, source_bucket_id])).toEqual([
      ['Bucket alpha', 'attributed', program.bucket.alpha], ['Bucket beta', 'attributed', program.bucket.beta],
      ['Bucket gamma', 'attributed', program.bucket.gamma], ['Unregistered link', 'unregistered_utm', null],
      ['Site origin unknown', 'relay_origin_unknown', null], ['Unattributed', 'unattributed', null],
    ]);
    expect(shown(overview, 'Bucket alpha')).toEqual([35, 20]);
    expect(shown(overview, 'Bucket beta')).toEqual([null, 15]); // nobody is a small group too
    expect(shown(overview, 'Bucket gamma')).toEqual([90, 90]);
    expect(['Unregistered link', 'Site origin unknown', 'Unattributed'].map((label) => shown(overview, label))).toEqual([[11, 11], [12, 12], [13, 13]]);
    // Beta changes as well, but a flag would tell something about its hidden first touch.
    expect(overview.attribution.filter((row) => row.model_sensitive).map(({ label }) => label)).toEqual(['Bucket alpha']);
  });

  it('is unavailable before the first run, while the conversions themselves are already counted', async () => {
    const program = await createProgram(harness);
    await program.convert({ count: 12 });
    const overview = await program.overview();
    expect(overview.now.goal_conversions).toBe(12);
    expect(overview.attribution).toHaveLength(6);
    expect(overview.attribution.every((row) => row.first_touch_credit_micros === null && row.last_touch_credit_micros === null)).toBe(true);
  });
});

describe('funnel and goal', () => {
  it('counts active conversions of every funnel stage in order, with the rate from the step before', async () => {
    const program = await createProgram(harness);
    await program.convert({ stage: 'signed_up', count: 90 });
    await program.convert({ stage: 'started', count: 40 });
    await program.convert({ stage: 'ordered', count: 10 });
    await program.convert({ stage: 'ordered', count: 15, state: 'withdrawn' });
    await program.convert({ stage: 'attended', count: 3 });
    const { funnel } = await program.overview();
    expect(funnel.map(({ stage_key, count, rate_from_previous }) => [stage_key, count, rate_from_previous])).toEqual([
      ['started', 40, null], ['ordered', 10, 0.25], ['attended', null, null],
    ]);
  });

  it('follows the primary goal unless another one is named', async () => {
    const program = await createProgram(harness);
    await program.convert({ stage: 'started', count: 40 });
    await program.convert({ stage: 'ordered', count: 11 });
    expect(await program.overview()).toMatchObject({ goal_stage_key: 'ordered', now: { goal_conversions: 11 } });
    expect(await program.overview('started')).toMatchObject({ goal_stage_key: 'started', now: { goal_conversions: 40 } });
  });

  it('leaves out a decision-blind stage while the program keeps decisions blind', async () => {
    const program = await createProgram(harness);
    await program.convert({ stage: 'attended', count: 25 });
    const setBlind = (enabled: boolean) => harness.sql(program.orgId, 'update program set decision_blindness_enabled = $2 where id = $1', [program.id, enabled]);
    await harness.sql(program.orgId, 'update program_stage set is_decision_blind = true where id = $1', [program.stage.attended]);
    await setBlind(true);
    expect(stepOf(await program.overview(), 'attended')).toBeUndefined();
    expect((await program.links()).goal_options.map(({ stage_key }) => stage_key)).toEqual(['started', 'ordered']);
    await setBlind(false);
    expect(stepOf(await program.overview(), 'attended')?.count).toBe(25);
  });
});

describe('now', () => {
  it('keeps the two click origins apart and carries out of both', async () => {
    const program = await createProgram(harness);
    const of = (row: Record<string, unknown>) => program.clicks({ source_bucket_id: program.bucket.alpha, ...row });
    await of({ edge_clicks: 100, unknown_ref_hits: 3 });
    expect((await program.overview()).now).toMatchObject({ edge_clicks: 100, origin_arrivals: 0, click_origin_mode: 'edge' });
    await of({ click_origin: 'origin_arrival', origin_arrivals: 40, carry_hits: 7, unknown_ref_hits: 2, provenance: 'origin_measured' });
    const { now, data_health } = await program.overview();
    expect(now).toMatchObject({ edge_clicks: 100, origin_arrivals: 40, click_origin_mode: 'mixed', carry_hits: 7 });
    expect(now.provenance).toEqual(['first_party', 'edge_measured', 'origin_measured']);
    expect(data_health.unknown_new_refs).toBe(5);
  });

  it('names the latest event of this program only', async () => {
    const [program, other] = [await createProgram(harness), await createProgram(harness)];
    expect((await program.overview()).now.last_event_at).toBeNull();
    const event = (target: TestProgram, occurred_at: string) =>
      target.insert('event', {
        id: uuidv7(), occurred_at, event_id: uuidv7(), event_type: 'arrival', schema_version: 1, program_id: target.id, payload_json: {}, provenance: 'first_party',
      });
    await event(program, '2026-10-03T10:00:00Z');
    await event(program, '2026-10-02T10:00:00Z');
    await event(other, '2026-10-09T10:00:00Z');
    expect((await program.overview()).now.last_event_at).toBe('2026-10-03T10:00:00.000Z');
  });
});

describe('reconciliation', () => {
  /** What the page says about a small group: how well the two sides agree, but none of the numbers. */
  const withheld = (status: string) => ({
    status, suppressed: true, reason: 'small_sample', origin_active: null, core_active: null, delta_pct: null,
  });

  it('has no percentage without a baseline from the origin', async () => {
    const program = await createProgram(harness);
    await program.convert({ stage: 'started', count: 12 });
    expect((await program.overview()).data_health.reconciliation).toEqual({
      status: 'unavailable', suppressed: false, origin_active: null, core_active: 12, delta_pct: null,
    });
  });

  it('withholds an empty group instead of reporting zero', async () => {
    const program = await createProgram(harness);
    expect((await program.overview()).data_health.reconciliation).toEqual(withheld('unavailable'));
  });

  it.each([
    { name: 'nine people', people: 9, origin: 9, status: 'ok' },
    { name: 'nine people, of whom the origin knows more', people: 9, origin: 12, status: 'hide' },
    { name: 'five people with three conversions each', people: 5, instances: 3, origin: 15, status: 'ok' },
    { name: 'three people in the origin and twelve here', people: 12, origin: 3, status: 'hide' },
  ])('withholds the numbers of $name', async ({ people, instances, origin, status }) => {
    const program = await createProgram(harness);
    await program.convert({ count: people, instances });
    await program.originTotal('2026-10-01', { ordered: origin });
    expect((await program.overview()).data_health.reconciliation).toEqual(withheld(status));
  });

  it('shows the numbers from ten people on', async () => {
    const program = await createProgram(harness);
    await program.convert({ count: 10 });
    await program.originTotal('2026-10-01', { ordered: 10 });
    expect((await program.overview()).data_health.reconciliation).toEqual({
      status: 'ok', suppressed: false, origin_active: 10, core_active: 10, delta_pct: 0,
    });
  });

  it('decides by the people it counted, not by those who came later, withdrew or are in another stage', async () => {
    const program = await createProgram(harness);
    await program.convert({ count: 9 });
    await program.convert({ count: 5, at: '2026-10-02T00:00:00Z' });
    await program.convert({ count: 5, state: 'withdrawn' });
    await program.convert({ stage: 'started', count: 40 });
    await program.originTotal('2026-10-01', { ordered: 20, started: 40 });
    expect((await program.overview()).data_health.reconciliation).toEqual(withheld('hide'));
  });

  it.each([
    { name: 'agrees at exactly 1 %', origin: 100, core: 99, status: 'ok' },
    { name: 'warns above 1 %', origin: 100, core: 98, status: 'warn' },
    { name: 'still warns at exactly 5 %', origin: 100, core: 95, status: 'warn' },
    { name: 'hides above 5 %', origin: 100, core: 94, status: 'hide' },
    { name: 'also when more arrived here than the origin knows of', origin: 94, core: 100, status: 'hide' },
  ])('$name', async ({ origin, core, status }) => {
    const program = await createProgram(harness);
    await program.convert({ count: core });
    await program.originTotal('2026-10-01', { ordered: origin });
    const { reconciliation } = (await program.overview()).data_health;
    expect(reconciliation).toMatchObject({ status, suppressed: false, origin_active: origin, core_active: core });
    expect(reconciliation.delta_pct).toBeCloseTo((Math.abs(origin - core) / Math.max(origin, core)) * 100, 10);
  });

  it('names what a connection of the whole organization measures, unless it is disabled', async () => {
    const program = await createProgram(harness);
    await harness.sql(program.orgId, `update connection set status = 'disabled' where id = $1`, [program.connectionId]);
    const said = async () => {
      const { now, funnel } = await program.overview();
      return [now.provenance, funnel[0]?.provenance];
    };
    const feed = await program.orgWideConnection('client_supplied');
    try {
      expect(await said()).toEqual([['client_supplied'], ['client_supplied']]);
      await harness.sql(program.orgId, `update connection set status = 'disabled' where id = $1`, [feed.id]);
      expect(await said()).toEqual([['first_party'], ['first_party']]);
    } finally {
      await feed.remove();
    }
  });

  it('reports the worst funnel stage of the latest day', async () => {
    const program = await createProgram(harness);
    await program.convert({ stage: 'started', count: 50 });
    await program.convert({ stage: 'ordered', count: 20 });
    await program.convert({ stage: 'signed_up', count: 10 });
    await program.originTotal('2026-10-01', { started: 500, ordered: 500 }); // replaced by the next day
    await program.originTotal('2026-10-02', { started: 50, ordered: 40, signed_up: 900 }); // signed_up is not in the funnel
    expect((await program.overview()).data_health.reconciliation).toEqual({
      status: 'hide', suppressed: false, origin_active: 40, core_active: 20, delta_pct: 50,
    });
  });

  it('adds up the origins of one day', async () => {
    const program = await createProgram(harness);
    const connector_id = uuidv7();
    await program.insert('connection', {
      id: connector_id, program_id: program.id, connector_type: 'webhook-generic', display_name: 'Second origin', status: 'active', capability_manifest_json: {},
    });
    await program.convert({ count: 30 });
    await program.originTotal('2026-10-01', { ordered: 10 });
    await program.insert('origin_daily_total', {
      program_id: program.id, day: '2026-10-01', connector_id, timezone: 'UTC', sent_at: '2026-10-01T23:59:59Z', arrivals_count: 0, binds_count: 0,
      opt_outs_count: 0, error_counts_json: {}, stage_counts_json: { ordered: { active: 20 } },
    });
    expect((await program.overview()).data_health.reconciliation).toMatchObject({ status: 'ok', origin_active: 30, core_active: 30 });
  });

  // The clocks go back during this local day, so it lasts 25 hours and ends at 08:00 UTC instead of 07:00.
  it('counts conversions up to the end of the day in the time zone of the program', async () => {
    const program = await createProgram(harness, { timezone: 'America/Los_Angeles' });
    await program.convert({ count: 1, at: '2026-11-01T06:59:59Z' }); // still October 31 there: earlier days count too
    await program.convert({ count: 2, at: '2026-11-02T07:59:59.999Z' });
    await program.convert({ count: 4, at: '2026-11-02T08:00:00Z' });
    await program.convert({ count: 8, at: '2026-11-01T12:00:00Z', state: 'reversed' });
    await program.originTotal('2026-11-01', { ordered: 3 });
    // The numbers are withheld, but any other count than three would not be ok.
    expect((await program.overview()).data_health.reconciliation).toEqual(withheld('ok'));
  });
});

describe('platform data', () => {
  it('names the first deadline that is still ahead, wherever the data is stored', async () => {
    const program = await createProgram(harness);
    const expiry = async () => (await program.overview()).data_health.platform_data_expires_at;
    expect(await expiry()).toBeNull();

    const restricted = (days: number) => ({ provenance: 'linkedin_api', delete_by: daysFromNow(days) });
    const post = { ...restricted(40), id: uuidv7() };
    const snapshot = { ...restricted(30), id: uuidv7() };
    const insight = { ...restricted(20), id: uuidv7() };
    const rollup = { ...restricted(10), id: uuidv7() };
    const { connectionId: connection_id, id: program_id } = program;
    const window = { window_start: '2026-10-01T00:00:00Z', window_end: '2026-10-02T00:00:00Z', observed_at: '2026-10-02T00:00:00Z', provisional: false };
    await program.insert('external_object', { ...post, connection_id, object_type: 'post', external_id: 'synthetic-1' });
    expect(await expiry()).toBe(post.delete_by);
    await program.insert('metric_snapshot', { ...snapshot, connection_id, metric_key: 'impressions', metric_value: 5, ...window });
    expect(await expiry()).toBe(snapshot.delete_by);
    await program.insert('insight', { ...insight, program_id, kind: 'summary', body_json: {} });
    expect(await expiry()).toBe(insight.delete_by);
    await program.clicks({ ...rollup, source_bucket_id: program.bucket.alpha });
    expect(await expiry()).toBe(rollup.delete_by);

    await program.clicks({ ...restricted(-1), source_bucket_id: program.bucket.beta }); // waits for the purge, no longer shown
    await program.clicks({ delete_by: daysFromNow(2), source_bucket_id: program.bucket.gamma }); // not platform data
    expect(await expiry()).toBe(rollup.delete_by);
  });
});

it('reports what only the worker can know as unavailable, not as fine', async () => {
  const program = await createProgram(harness, { tenant: 'nonHive' });
  expect(await program.overview()).toMatchObject({
    currency: 'EUR', cost: { status: 'uncosted', loaded_cents: null }, data_health: { registry_snapshot_age_s: null, default_partition_rows: null },
  });
});
