import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import {
  ALL_CAPABILITIES, createIngestHarness, golden, type IngestHarness, loadTenant, mintRef, NOON, stage, subjectId, type TestEvent,
} from './testing/harness';

const demo = loadTenant('org_hive_demo');
const other = loadTenant('org_non_hive');
const sectionStage = demo.text('program_stage', 'key', 1);
const goalStage = demo.text('program_stage', 'key', 2);
const sections = demo.rows('program_stage_section').map((row) => String(row.section_key));
const purchase = other.text('program_stage', 'key', 1);
let h: IngestHarness;

beforeAll(async () => {
  h = await createIngestHarness(inject('templateDatabase'), [demo, other]);
  await h.setManifest(demo, ALL_CAPABILITIES);
});
afterAll(() => h.close());
afterEach(async () => {
  vi.restoreAllMocks();
  for (const { orgId } of [demo, other]) {
    for (const table of ['event', 'event_dedupe', 'rollup_daily', 'touch', 'conversion', 'subject']) await h.sql(orgId, `delete from ${table}`);
  }
});

const conversions = (orgId = demo.orgId) =>
  h.sql(orgId, `select c.*, g.key as stage_key from conversion c join program_stage g on g.org_id = c.org_id and g.id = c.stage_id order by g.position, c.occurrence_seq`);
const touches = (orgId = demo.orgId) => h.sql(orgId, 'select * from touch order by id');
const payloads = async (orgId = demo.orgId) => (await h.sql(orgId, 'select payload_json from event order by occurred_at, id')).map((row) => row.payload_json as Record<string, unknown>);

describe('conversion state machine', () => {
  it('follows GF-14', async () => {
    const fixture = golden<{ events: TestEvent[]; expected: { reason_codes: string[]; conversions: { stage_key: string; current_state: string; entered_at: string }[] } }>('gf-14');
    expect(await h.reasons(demo, fixture.events)).toEqual(fixture.expected.reason_codes);
    expect((await conversions()).map((row) => ({ stage_key: row.stage_key, current_state: row.current_state, entered_at: (row.entered_at as Date).toISOString().replace('.000Z', 'Z') })))
      .toEqual(fixture.expected.conversions);
  });

  it.each(['withdrawn', 'declined', 'deferred', 'reversed'])('does not enter a %s conversion again', async (state) => {
    expect(await h.reasons(demo, [stage(1, goalStage), stage(1, goalStage, state), stage(1, goalStage)])).toEqual(['ok', 'ok', 'invalid_state_action']);
    const reopened = state === 'reversed' ? 'invalid_state_action' : 'ok';
    expect(await h.reasons(demo, [stage(1, goalStage, 'resubmitted')])).toEqual([reopened]);
  });

  it('refuses transitions of conversions that do not exist or cannot be reversed', async () => {
    expect(await h.reasons(demo, [stage(1, goalStage, 'withdrawn'), stage(1, 'no_such_stage'), stage(1, goalStage, 'entered', { instance_key: 'second' })]))
      .toEqual(['invalid_state_action', 'unknown_stage_key', 'invalid_schema']);
    // A rejected event leaves nothing behind, not even its subject or dedupe marker.
    expect(await h.sql(demo.orgId, 'select 1 from subject')).toEqual([]);
    expect(await h.sql(demo.orgId, 'select 1 from event_dedupe')).toEqual([]);
  });

  it('counts one conversion when the same entry arrives many times at once', async () => {
    const db = h.connect(5);
    const reasons = (await Promise.all(Array.from({ length: 8 }, () => h.reasons(demo, [stage(1, goalStage)], { db })))).flat();
    expect(reasons.filter((reason) => reason === 'ok')).toHaveLength(1);
    expect(reasons.filter((reason) => reason === 'duplicate_event')).toHaveLength(7);
    expect(await conversions()).toHaveLength(1);
  });
});

describe('repeatable stages', () => {
  it('follows GF-15 on a tenant that shares nothing with the other one', async () => {
    const fixture = golden<{ events: TestEvent[]; expected: { reason_codes: string[]; conversions: number; subjects: number } }>('gf-15');
    expect(await h.reasons(other, fixture.events)).toEqual(fixture.expected.reason_codes);
    const rows = await conversions(other.orgId);
    expect(rows).toHaveLength(fixture.expected.conversions);
    expect(rows.map((row) => row.occurrence_seq)).toEqual([1, 2]);
    expect(await h.sql(other.orgId, 'select 1 from subject')).toHaveLength(fixture.expected.subjects);
  });

  it('needs a usable instance_key', async () => {
    const keys = [undefined, '   ', 'x'.repeat(513), 'person@example.invalid', 'order-1'];
    expect(await h.reasons(other, keys.map((instance_key) => stage(1, purchase, 'entered', instance_key === undefined ? {} : { instance_key }))))
      .toEqual(['missing_instance_key', 'missing_instance_key', 'invalid_schema', 'invalid_schema', 'ok']);
  });

  it('needs the capability, and never takes section progress', async () => {
    const progress = { event_type: 'stage.progress', payload: { identity_namespace: 'origin', external_subject_id: subjectId(1), stage_key: purchase, completed_section_keys: [], last_active_at: NOON } };
    await h.setManifest(other, { supports_stage_progress: true });
    expect(await h.reasons(other, [progress])).toEqual(['invalid_schema']);
    await h.setManifest(other, { supports_repeat_conversions: false });
    expect(await h.reasons(other, [stage(1, purchase, 'entered', { instance_key: 'order-1' })])).toEqual(['capability_disabled']);
    await h.setManifest(other, {});
    expect(await h.reasons(other, [progress])).toEqual(['capability_disabled']);
  });
});

describe('section progress', () => {
  const progress = (completed: string[], over: Record<string, unknown> = {}): TestEvent => ({
    event_type: 'stage.progress',
    payload: { identity_namespace: 'origin', external_subject_id: subjectId(1), stage_key: sectionStage, completed_section_keys: completed, last_active_at: NOON, ...over },
  });

  it('only grows, in section order, and keeps the latest activity', async () => {
    const [first, second, third, fourth] = sections as [string, string, string, string];
    expect(await h.reasons(demo, [
      stage(1, sectionStage, 'entered', { completed_section_keys: [third] }),
      progress([first], { current_section_key: second, last_active_at: '2026-10-01T13:00:00+02:00' }),
      progress([fourth, first], { last_active_at: '2026-10-01T10:00:00Z' }),
    ])).toEqual(['ok', 'ok', 'ok']);
    expect(await conversions()).toMatchObject([{
      completed_section_keys: [first, third, fourth], furthest_section_position: 4, current_section_key: second, last_active_at: new Date('2026-10-01T11:00:00Z'),
    }]);
    expect(await h.reasons(demo, [progress([], { current_section_key: null })])).toEqual(['ok']);
    expect(await conversions()).toMatchObject([{ completed_section_keys: [first, third, fourth], current_section_key: null }]);
  });

  it('rejects unknown sections, missing conversions and stages without sections', async () => {
    expect(await h.reasons(demo, [
      progress([]), stage(1, sectionStage), progress(['no_such_section']), progress([], { current_section_key: 'no_such_section' }),
      progress([], { stage_key: goalStage }), stage(1, goalStage, 'entered', { completed_section_keys: [sections[0]] }),
      progress([], { last_active_at: '2027-02-01T00:00:00Z' }),
    ])).toEqual(['invalid_state_action', 'ok', 'invalid_schema', 'invalid_schema', 'capability_disabled', 'capability_disabled', 'future_timestamp']);
  });
});

describe('inline attribution', () => {
  const buy = (n: number, inline_ref: unknown, over: Record<string, unknown> = {}) => stage(n, purchase, 'entered', { instance_key: `order-${n}`, inline_ref, ...over });

  it('turns a verified inline ref into a touch and invents no arrival', async () => {
    const ref = mintRef(h.env, other);
    expect(await h.reasons(other, [buy(1, { ref, arrived_at: '2026-10-01T11:00:00+00:00' }), buy(2, { ref: null, utm: { source: 'Forum', medium: 'post' } })])).toEqual(['ok', 'ok']);
    expect(await touches(other.orgId)).toMatchObject([
      { carried_by: 'inline_conversion', touch_type: 'click', click_origin: 'edge_redirect', ref_integrity: 'signed_click', placement_ref_id: other.placementId, arrived_at: new Date('2026-10-01T11:00:00Z') },
      { carried_by: 'inline_conversion', touch_type: 'utm_only', ref_integrity: 'utm_only', placement_ref_id: null, arrived_at: new Date(NOON) },
    ]);
    expect(await h.sql(other.orgId, `select 1 from event where event_type = 'arrival'`)).toEqual([]);
    expect(await h.sql(other.orgId, 'select 1 from rollup_daily where edge_clicks + origin_arrivals > 0')).toEqual([]);
  });

  it('keeps the conversion when the metadata is empty', async () => {
    const empty = [null, { ref: null }, { ref: null, utm: null }, { ref: null, utm: {} }, { ref: null, utm: { source: '  ', term: '' } }, { ref: null, via: other.refCode }];
    expect(await h.reasons(other, empty.map((inline, i) => buy(i + 1, inline)))).toEqual(empty.map(() => 'ok'));
    expect(await conversions(other.orgId)).toHaveLength(empty.length);
    expect(await touches(other.orgId)).toEqual([]);
    expect((await payloads(other.orgId)).every((payload) => !('inline_ref' in payload))).toBe(true);
  });

  it('keeps the conversion when the ref does not verify, and drops only the touch', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const signed = mintRef(h.env, other);
    await h.sql(other.orgId, `update placement_ref set status = 'retired', retired_at = '2026-09-15T00:00:00Z' where ref_code = $1`, [other.text('placement_ref', 'ref_code', 1)]);
    const broken: unknown[] = [
      { ref: 'nonsense' }, { ref: `${signed.slice(0, 43)}${signed.endsWith('0') ? 'G' : '0'}` }, { ref: mintRef(h.env, other, { at: '2026-07-01T00:00:00Z' }) },
      { ref: demo.refCode }, { ref: other.text('placement_ref', 'ref_code', 1) }, { ref: signed, arrived_at: '2026-10-02T00:00:00Z' },
    ];
    try {
      expect(await h.reasons(other, broken.map((inline, i) => buy(i + 1, inline)))).toEqual(broken.map(() => 'ok'));
    } finally {
      await h.sql(other.orgId, `update placement_ref set status = 'active', retired_at = null where ref_code = $1`, [other.text('placement_ref', 'ref_code', 1)]);
    }
    expect(await conversions(other.orgId)).toHaveLength(broken.length);
    expect(await touches(other.orgId)).toEqual([]);
    const reasons = ['invalid_ref_format', 'invalid_ref_sig', 'expired_ref', 'unknown_ref', 'retired_ref', 'invalid_timestamp'];
    for (const reason of reasons) expect(warn.mock.calls.flat().join('\n')).toContain(`inline_ref_dropped:${reason} count=1`);
    expect((await payloads(other.orgId)).every((payload) => !('inline_ref' in payload))).toBe(true);
  });

  it('still rejects structural and hygiene errors', async () => {
    const malformed: unknown[] = [
      { ref: '' }, { ref: 'x'.repeat(129) }, { ref: null, extra: true }, { ref: null, arrived_at: '2026-10-01' },
      { ref: null, utm: { source: 'person@example.invalid' } }, { ref: null, utm: { source: 'person%40example.invalid' } }, { ref: null, utm: { term: 'a\u0007b' } },
    ];
    expect(await h.reasons(other, malformed.map((inline, i) => buy(i + 1, inline)))).toEqual(malformed.map(() => 'invalid_schema'));
    expect(await conversions(other.orgId)).toEqual([]);
  });

  it('attributes a second purchase to the same click without a second touch', async () => {
    const ref = mintRef(h.env, other);
    const again = stage(1, purchase, 'entered', { instance_key: 'order-9', inline_ref: { ref } });
    expect(await h.reasons(other, [buy(1, { ref }), again])).toEqual(['ok', 'ok']);
    expect(await touches(other.orgId)).toHaveLength(1);
    expect(await h.sql(other.orgId, 'select 1 from rollup_daily where carry_hits > 0')).toEqual([]);
  });
});

describe('stored payloads', () => {
  it('hold no subject, no key version and no address', async () => {
    expect(await h.reasons(demo, [stage(1, goalStage, 'entered', {
      hmac_key_version: 1, referrer_subject_id: subjectId(2), self_reported_source: ' from  person@example.invalid, or person%40example.invalid at the fair ', is_returning: true,
    })])).toEqual(['ok']);
    expect(await conversions()).toMatchObject([{ self_reported_source: 'from  [redacted] or [redacted] at the fair', is_returning: true }]);
    const [payload] = await payloads();
    expect(payload).toMatchObject({ stage_key: goalStage, state_action: 'entered', self_reported_source: 'from  [redacted] or [redacted] at the fair' });
    expect(JSON.stringify(payload)).not.toMatch(/subject|hmac|ledger|v1_|el_v|@|%40/);
  });

  it('carry the ledger hash of the subject in the dedupe marker only', async () => {
    await h.reasons(demo, [stage(1, goalStage)]);
    const [subject] = await h.sql(demo.orgId, 'select ledger_hash from subject');
    expect(subject?.ledger_hash).toMatch(/^el_v1_[0-9a-f]{64}$/);
    expect(await h.sql(demo.orgId, 'select subject_id_hash, expires_at >= $1::timestamptz + interval \'13 months\' as kept from event_dedupe', [NOON]))
      .toEqual([{ subject_id_hash: subject?.ledger_hash, kept: true }]);
  });

  it('take self-reports only with the capability', async () => {
    await h.setManifest(demo, { ...ALL_CAPABILITIES, supports_self_report: false });
    try {
      expect(await h.reasons(demo, [stage(1, goalStage, 'entered', { self_reported_source: 'a friend' }), stage(1, goalStage, 'entered', { self_reported_source: ' ' })])).toEqual(['capability_disabled', 'ok']);
    } finally {
      await h.setManifest(demo, ALL_CAPABILITIES);
    }
  });
});
