import { UNKNOWN_NEW_DAILY_CAP } from '@waggle/contracts/constants';
import { generateRef7 } from '@waggle/contracts/ref-codec';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { ALL_CAPABILITIES, arrival, bind, createIngestHarness, type IngestHarness, loadTenant, mintRef, subjectId, vector, VECTORS } from './testing/harness';

const demo = loadTenant('org_hive_demo');
const other = loadTenant('org_non_hive');
let h: IngestHarness;

beforeAll(async () => {
  h = await createIngestHarness(inject('templateDatabase'), [demo, other]);
  await h.setManifest(demo, ALL_CAPABILITIES);
});
afterAll(() => h.close());
afterEach(async () => {
  vi.restoreAllMocks();
  for (const table of ['event', 'event_dedupe', 'rollup_daily', 'touch', 'rate_limit_bucket']) await h.sql(demo.orgId, `delete from ${table}`);
});

const rollups = () =>
  h.sql(demo.orgId, `select day::text, click_origin, provenance, placement_ref_id, source_bucket_id, edge_clicks::int, origin_arrivals::int, carry_hits::int, shared_touches::int, unknown_ref_hits::int
    from rollup_daily order by day, click_origin, placement_ref_id nulls last`);
const events = () => h.sql(demo.orgId, `select ref_code, click_id, carry, click_origin, ref_integrity, registry_status, payload_json from event where event_type = 'arrival' order by occurred_at, id`);
const at = (time: string) => ({ occurred_at: `2026-10-01T${time}Z` });

describe('arrivals', () => {
  it('counts a click once, on its own measurement point and in the program day', async () => {
    const ref = mintRef(h.env, demo, { source: 'origin', at: '2026-10-01T05:00:00Z' });
    // 05:30 UTC is still the evening of September 30 in the program's time zone.
    expect(await h.reasons(demo, [{ ...arrival(ref), ...at('05:30:00') }, { ...arrival(ref), ...at('05:30:10') }])).toEqual(['ok', 'duplicate_event']);
    expect(await rollups()).toEqual([{
      day: '2026-09-30', click_origin: 'origin_arrival', provenance: 'origin_measured', placement_ref_id: demo.placementId, source_bucket_id: demo.bucketId,
      edge_clicks: 0, origin_arrivals: 1, carry_hits: 0, shared_touches: 0, unknown_ref_hits: 0,
    }]);
    expect(await events()).toMatchObject([{ ref_code: demo.refCode, carry: false, click_origin: 'origin_arrival', ref_integrity: 'origin_signed', registry_status: 'verified' }]);
  });

  it('stores bots and previews without counting them as clicks', async () => {
    const classes = ['bot', 'preview', 'prefetch', 'unknown'];
    const reasons = await h.reasons(demo, classes.map((traffic_class) => arrival(mintRef(h.env, demo, { source: 'origin' }), { traffic_class })));
    expect(reasons).toEqual(['ok', 'ok', 'ok', 'ok']);
    expect(await events()).toHaveLength(4);
    expect(await rollups()).toMatchObject([{ origin_arrivals: 1 }]);
  });

  it('accepts arrivals from the origin only and with the capability only', async () => {
    const ref = mintRef(h.env, demo, { source: 'origin' });
    expect(await h.reasons(demo, [arrival(ref, { click_origin: 'edge_redirect' }), arrival(ref, { click_origin: 'none' })])).toEqual(['invalid_click_origin', 'invalid_click_origin']);
    expect(await h.reasons(other, [arrival(other.refCode)])).toEqual(['capability_disabled']);
    expect(await events()).toEqual([]);
  });

  it('files unknown refs under no placement, and keeps them visible', async () => {
    const unknown = generateRef7();
    expect(await h.reasons(demo, [arrival(mintRef(h.env, demo, { source: 'origin', ref7: unknown })), arrival(unknown)])).toEqual(['ok', 'ok']);
    expect(await rollups()).toMatchObject([{ placement_ref_id: null, source_bucket_id: null, origin_arrivals: 2, unknown_ref_hits: 2 }]);
    expect(await events()).toMatchObject([{ ref_code: unknown, registry_status: 'unverified' }, { ref_code: unknown, registry_status: 'unverified' }]);
  });

  it('caps the distinct made-up codes of a day and folds the rest into one', async () => {
    const day = '2026-10-01T00:00:00Z';
    const known = generateRef7();
    await h.sql(demo.orgId, `insert into rate_limit_bucket (org_id, bucket_key, window_start, count, expires_at) values ($1, $2, $3, $4, now() + interval '2 days')`,
      [demo.orgId, `unknown_new:${demo.programId}`, day, UNKNOWN_NEW_DAILY_CAP - 1]);
    const overflowing = generateRef7();
    expect(await h.reasons(demo, [arrival(known), arrival(overflowing), arrival(known), { ...arrival(overflowing), occurred_at: '2026-10-02T12:00:00Z' }])).toEqual(['ok', 'ok', 'ok', 'ok']);
    const stored = await events();
    expect(stored.map((row) => row.ref_code)).toEqual([known, '__unknown_overflow__', known, overflowing]);
    expect(JSON.stringify(stored[1])).not.toContain(overflowing);
    // A signed ref proves that the origin minted it, so it needs no cap.
    const signed = generateRef7();
    expect(await h.reasons(demo, [arrival(mintRef(h.env, demo, { source: 'origin', ref7: signed }))])).toEqual(['ok']);
    expect((await events()).map((row) => row.ref_code)).toContain(signed);
  });
});

describe('carry hits', () => {
  const carried = (ref: string, time: string, over: Record<string, unknown> = {}) => ({ ...arrival(ref, { carry: true, click_id: VECTORS.click_id, ...over }), ...at(time) });
  const carryTotal = async () => (await h.sql(demo.orgId, 'select coalesce(sum(carry_hits), 0)::int as n from rollup_daily'))[0]?.n;

  it('rejects a carry from the edge or without a click id', async () => {
    expect(await h.reasons(demo, [
      carried(vector('V1_EDGE'), '12:00:10', { click_origin: 'edge_redirect' }),
      carried(vector('V1_EDGE'), '12:00:10', { click_id: null }),
      carried(demo.refCode, '12:00:10'), // the click id next to a bare ref is not signed
    ])).toEqual(['invalid_schema', 'invalid_schema', 'invalid_schema']);
    expect(await carryTotal()).toBe(0);
  });

  it('counts a returning visitor once per UTC hour and never as an arrival (case a, GF-16)', async () => {
    expect(await h.reasons(demo, [
      carried(vector('V1_EDGE'), '12:10:00'), carried(vector('V1_EDGE'), '12:59:59'), carried(vector('V1_EDGE'), '13:00:00'),
    ])).toEqual(['ok', 'duplicate_event', 'ok']);
    expect(await rollups()).toMatchObject([{ click_origin: 'origin_arrival', provenance: 'origin_measured', origin_arrivals: 0, edge_clicks: 0, carry_hits: 2 }]);
  });

  it('counts a repeated bind on the neutral origin (case b)', async () => {
    const ref = vector('V1_EDGE');
    expect(await h.reasons(demo, [bind(1, ref), { ...bind(1, ref), ...at('12:20:00') }, { ...bind(1, ref), ...at('12:30:00') }])).toEqual(['ok', 'duplicate_event', 'duplicate_event']);
    expect(await rollups()).toEqual([expect.objectContaining({ click_origin: 'none', provenance: 'first_party', placement_ref_id: demo.placementId, carry_hits: 1, edge_clicks: 0, origin_arrivals: 0, shared_touches: 0 })]);
    expect(await h.sql(demo.orgId, 'select 1 from touch')).toHaveLength(1);
  });

  it.each([['a then b', false], ['b then a', true]])('counts at most one hit across both cases in one hour: %s', async (_name, bindFirst) => {
    const ref = vector('V1_EDGE');
    expect(await h.reasons(demo, [bind(2, ref)])).toEqual(['ok']);
    const both = [carried(ref, '12:15:00'), { ...bind(2, ref), ...at('12:16:00') }];
    await h.reasons(demo, bindFirst ? both.reverse() : both);
    expect(await carryTotal()).toBe(1);
    await h.reasons(demo, [carried(ref, '13:15:00'), { ...bind(2, ref), ...at('13:16:00') }]);
    expect(await carryTotal()).toBe(2);
    const markers = await h.sql(demo.orgId, `select dedupe_key, subject_id_hash from event_dedupe where source_namespace = 'core:carry' order by 1`);
    expect(markers).toEqual(['2026100112', '2026100113'].map((hour) => ({ dedupe_key: `carry:${demo.placementId}:${VECTORS.click_id}:${hour}`, subject_id_hash: null })));
  });

  it('holds the limit when both cases race', async () => {
    const ref = vector('V1_EDGE');
    await h.reasons(demo, [bind(3, ref)]);
    const db = h.connect(6);
    await Promise.all(Array.from({ length: 10 }, (_, i) =>
      h.reasons(demo, [i % 2 === 0 ? carried(ref, '12:15:00') : { ...bind(3, ref), ...at('12:16:00') }], { db })));
    expect(await carryTotal()).toBe(1);
  });

  it('is not confused with the first arrival of the same click', async () => {
    const ref = mintRef(h.env, demo, { source: 'origin', clickId: VECTORS.click_id });
    expect(await h.reasons(demo, [arrival(ref), carried(ref, '12:05:00')])).toEqual(['ok', 'ok']);
    expect(await rollups()).toMatchObject([{ origin_arrivals: 1, carry_hits: 1 }]);
  });
});

describe('event envelope', () => {
  it('names the reason for each malformed event and leaves the rest alone', async () => {
    const ok = arrival(mintRef(h.env, demo, { source: 'origin' }));
    const badPayload = { ...bind(1, demo.refCode).payload };
    const { identity_namespace: _ns, ...noNamespace } = badPayload;
    const { external_subject_id: _id, ...noSubject } = badPayload;
    const cases: [Record<string, unknown>, string][] = [
      [{ ...ok, event_type: 'page.viewed' }, 'unknown_event_type'],
      [{ event_type: 'touch.bound', payload: noNamespace }, 'missing_identity_namespace'],
      [{ event_type: 'touch.bound', payload: noSubject }, 'missing_external_subject_id'],
      [{ event_type: 'touch.bound', payload: { ...badPayload, external_subject_id: 'person@example.invalid' } }, 'invalid_schema'],
      [{ event_type: 'touch.bound', payload: { ...badPayload, external_subject_id: 'v2_abc', hmac_key_version: 1 } }, 'invalid_schema'],
      [{ ...ok, occurred_at: '2026-10-01T12:00:00' }, 'invalid_timestamp'],
      [{ ...ok, occurred_at: '2025-12-31T23:59:59Z' }, 'invalid_timestamp'],
      [{ ...ok, occurred_at: '2027-01-01T00:00:00Z' }, 'future_timestamp'],
      [{ ...ok, provenance: 'platform_reported' }, 'invalid_schema'],
      [{ ...ok, event_id: 'person@example.invalid' }, 'invalid_schema'],
      [{ ...ok, payload: { ...ok.payload, extra: 1 } }, 'invalid_schema'],
      [ok, 'ok'],
    ];
    expect(await h.reasons(demo, cases.map(([event]) => event as never))).toEqual(cases.map(([, reason]) => reason));
  });

  it('reports a NUL character as a permanent error instead of asking for retries', async () => {
    const result = (await h.send(demo, [bind(1, demo.refCode, { external_subject_id: 'v1_\u0000' })])).results[0];
    expect(result).toMatchObject({ reason_code: 'invalid_schema', retryable: false });
  });

  it('never logs a ref, a subject or a payload value', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const unknown = generateRef7();
    await h.reasons(demo, [arrival(unknown), bind(9, vector('V2_NURTURE'), { via: 'garbage' }), bind(9, demo.refCode, { external_subject_id: 'v1_\u0000' })]);
    const output = [...warn.mock.calls, ...error.mock.calls].flat().join('\n');
    expect(output).toContain('nurture_mismatch');
    expect(output).toContain('relay_origin_unknown');
    for (const secret of [unknown, subjectId(9), demo.refCode, VECTORS.click_id, 'garbage']) expect(output).not.toContain(secret);
  });

  it('warns when the origin and the registry disagree about nurture', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const warned = async (event: Parameters<typeof h.reasons>[1][number]) => {
      warn.mockClear();
      expect(await h.reasons(demo, [event])).toEqual(['ok']);
      return warn.mock.calls.flat().join().includes('nurture_mismatch');
    };
    expect(await warned(arrival(demo.refCode, { is_nurture: true }))).toBe(true);
    expect(await warned(arrival(demo.refCode, { is_nurture: false }))).toBe(false);
    expect(await warned(arrival(demo.refCode))).toBe(false);
    expect(await warned(bind(20, demo.refCode, { is_nurture: true }))).toBe(true);
    expect(await warned(bind(21, demo.refCode, { is_nurture: false }))).toBe(false);
  });

  it('gives up on a batch when the database keeps failing, and asks for a retry', async () => {
    const db = h.connect();
    let calls = 0;
    const failing = new Proxy(db, {
      get(target, property, receiver) {
        if (property !== 'transaction') return Reflect.get(target, property, receiver);
        // The first transaction loads the scope; every later one fails.
        return () => (calls++ === 0 ? target.transaction() : { execute: () => Promise.reject(new Error('connection lost')) });
      },
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const response = await h.send(demo, Array.from({ length: 10 }, () => arrival(demo.refCode)), { db: failing });
    expect(response.results.every((result) => result.reason_code === 'internal_error' && result.retryable)).toBe(true);
    expect(calls).toBe(4);
  });
});
