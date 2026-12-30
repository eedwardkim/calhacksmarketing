import { describe, expect, it } from 'vitest';
import { EVENT_TYPES, REASON_CODES } from './enums';
import type { EventType } from './enums';
import {
  ArrivalPayloadSchema,
  EdgeBatchItemSchema,
  EdgeBatchRequestSchema,
  EventEnvelopeSchema,
  IngestBatchRequestSchema,
  IngestBatchResponseSchema,
  IngestBatchShellSchema,
  StageEnteredPayloadSchema,
  TouchBoundPayloadSchema,
  UtmSchema,
  bucketMonth,
  carryDedupeKey,
  dailyTotalsDedupeKey,
  edgeArrivalDedupeKey,
  effectiveHmacKeyVersion,
  isNonEmptyUtm,
  normalizeUtm,
  originArrivalDedupeKey,
  reminderAssignedDedupeKey,
  sendgridDedupeKey,
  stageEnteredDedupeKey,
  stageProgressDedupeKey,
  subjectDeletedDedupeKey,
  touchBoundDedupeKey,
} from './ingest';

const ID = '01940000-0000-7000-8000-000000000001';
const PLACEMENT = '01940000-0000-7000-8000-000000000002';
const EVENT_ID = '01940000-0000-7000-8000-000000000003';
const NOW = '2026-10-01T12:00:00Z';
const CLICK_ID = '010203040506';
const EMAIL = 'person@example.invalid';

const subject = { identity_namespace: 'origin.users', external_subject_id: `v1_${'a'.repeat(64)}` };

const arrival = {
  ref: '7K3QXMT',
  click_id: CLICK_ID,
  click_origin: 'origin_arrival',
  via: null,
  carry: false,
  traffic_class: 'human',
  device_class: 'mobile',
  ref_integrity: 'origin_signed',
  registry_status: 'verified',
};
const touchBound = {
  ...subject,
  ref: '7K3QXMT',
  click_id: CLICK_ID,
  via: null,
  arrived_at: '2026-10-01T05:00:00-07:00',
  carried_by: 'cookie',
  ref_integrity: 'signed_click',
  registry_status: 'verified',
  touch_class: 'click',
  is_nurture: false,
};
const stageEntered = { ...subject, stage_key: 'purchased', state_action: 'entered', instance_key: 'order-1' };
const stageProgress = {
  ...subject,
  stage_key: 'started',
  completed_section_keys: ['profile'],
  current_section_key: null,
  last_active_at: NOW,
};
const counts = { entered: 4, active: 3, withdrawn: 1, reversed: 0 };
const dailyTotals = {
  day: '2026-10-01',
  timezone: 'America/Los_Angeles',
  arrivals_count: 10,
  binds_count: 5,
  opt_outs_count: 0,
  stage_counts: { purchased: counts },
  error_counts: { invalid_ref: 0, expired_ref: 0, retired_ref: 0, outbox_error: 0, rate_limited: 0 },
};
const reminderAssigned = { ...subject, campaign_key: 'deadline_week', run_id: ID, arm: 'holdout' };
const subjectDeleted = { ...subject, reason: 'opt_out', requested_at: NOW };

const payloads: Record<EventType, object> = {
  arrival,
  'touch.bound': touchBound,
  'stage.entered': stageEntered,
  'stage.progress': stageProgress,
  daily_totals: dailyTotals,
  'reminder.assigned': reminderAssigned,
  'subject.deleted': subjectDeleted,
};
const envelope = (event_type: string, payload: object, overrides: object = {}) => ({
  event_id: EVENT_ID,
  event_type,
  occurred_at: NOW,
  provenance: 'first_party',
  payload,
  ...overrides,
});
const accepts = (event_type: string, payload: object, overrides?: object) =>
  EventEnvelopeSchema.safeParse(envelope(event_type, payload, overrides)).success;

describe('event envelopes', () => {
  it.each(EVENT_TYPES)('accepts a valid %s and rejects unknown payload fields', (type) => {
    expect(accepts(type, payloads[type])).toBe(true);
    expect(accepts(type, { ...payloads[type], note: 'free text' })).toBe(false);
  });

  it.each(EVENT_TYPES)('requires every mandatory field of %s', (type) => {
    const optional = new Set(['instance_key', 'current_section_key']);
    for (const field of Object.keys(payloads[type]).filter((name) => !optional.has(name))) {
      expect(accepts(type, { ...payloads[type], [field]: undefined }), field).toBe(false);
    }
  });

  it('rejects unknown types, extra envelope fields and provider provenance', () => {
    expect(accepts('page.view', arrival)).toBe(false);
    expect(accepts('arrival', arrival, { org_id: ID })).toBe(false);
    for (const provenance of ['platform_reported', 'linkedin_api', 'estimated']) {
      expect(accepts('arrival', arrival, { provenance })).toBe(false);
    }
  });

  it('bounds event_id to 1..128 characters', () => {
    expect(accepts('arrival', arrival, { event_id: 'x'.repeat(128) })).toBe(true);
    expect(accepts('arrival', arrival, { event_id: 'x'.repeat(129) })).toBe(false);
    expect(accepts('arrival', arrival, { event_id: '' })).toBe(false);
  });

  it('requires UTC with a trailing Z for occurred_at, down to microseconds', () => {
    for (const occurred_at of ['2026-10-01T12:00:00Z', '2026-10-01T12:00:00.123456Z']) {
      expect(accepts('arrival', arrival, { occurred_at })).toBe(true);
    }
    for (const occurred_at of [
      '2026-10-01T12:00:00',
      '2026-10-01T12:00Z',
      '2026-10-01T12:00:00+00:00',
      '2026-10-01T12:00:00.1234567Z',
      '2026-02-30T12:00:00Z',
      '2026-10-01',
    ]) {
      expect(accepts('arrival', arrival, { occurred_at }), occurred_at).toBe(false);
    }
  });
});

describe('arrival', () => {
  const ok = (overrides: object) => ArrivalPayloadSchema.safeParse({ ...arrival, ...overrides }).success;

  it('allows carry only on origin arrivals that have a click id', () => {
    expect(ok({ carry: true })).toBe(true);
    expect(ok({ carry: true, click_id: null })).toBe(false);
    expect(ok({ carry: true, click_origin: 'edge_redirect' })).toBe(false);
    expect(ok({ carry: true, click_origin: 'none' })).toBe(false);
  });

  it('requires exactly 12 lowercase hex characters for click_id', () => {
    expect(ok({ click_id: '000000000000' })).toBe(true);
    for (const click_id of ['01020304050', '0102030405067', '01020304050A', '']) expect(ok({ click_id })).toBe(false);
  });
});

describe('subject-bearing payloads', () => {
  const ok = (overrides: object) => TouchBoundPayloadSchema.safeParse({ ...touchBound, ...overrides }).success;

  it('allows a null ref only together with a non-empty utm', () => {
    expect(ok({ ref: null, click_id: null, utm: { source: 'newsletter' } })).toBe(true);
    expect(ok({ ref: null })).toBe(false);
    expect(ok({ ref: null, utm: null })).toBe(false);
    expect(ok({ ref: null, utm: {} })).toBe(false);
    expect(ok({ ref: null, utm: { source: '   ' } })).toBe(false);
  });

  it('rejects identifiers that contain "@"', () => {
    expect(ok({ external_subject_id: EMAIL })).toBe(false);
    expect(ok({ referrer_subject_id: EMAIL })).toBe(false);
    expect(ok({ external_subject_id: 'x'.repeat(129) })).toBe(false);
  });

  it('restricts identity_namespace', () => {
    expect(ok({ identity_namespace: 'a'.repeat(64) })).toBe(true);
    for (const identity_namespace of ['', 'Origin', 'a b', 'a'.repeat(65)]) expect(ok({ identity_namespace })).toBe(false);
  });

  it('rejects an explicit key version that disagrees with the prefix', () => {
    expect(ok({ hmac_key_version: 1 })).toBe(true);
    expect(ok({ hmac_key_version: 2 })).toBe(false);
    for (const type of ['stage.entered', 'stage.progress', 'reminder.assigned', 'subject.deleted'] as const) {
      expect(accepts(type, { ...payloads[type], hmac_key_version: 2 })).toBe(false);
    }
  });

  it('derives the effective key version', () => {
    expect(effectiveHmacKeyVersion('v3_abc')).toBe(3);
    expect(effectiveHmacKeyVersion('v3_abc', 3)).toBe(3);
    expect(effectiveHmacKeyVersion('v3_abc', 4)).toBeNull();
    expect(effectiveHmacKeyVersion('legacy-pilot-id')).toBe(1);
    expect(effectiveHmacKeyVersion('legacy-pilot-id', 2)).toBe(2);
  });

  describe('inline_ref', () => {
    const stage = (inline_ref: unknown) => StageEnteredPayloadSchema.safeParse({ ...stageEntered, inline_ref });

    it.each([
      [null],
      [{ ref: '7K3QXMT' }],
      [{ ref: null, utm: { source: 'newsletter', medium: 'email' } }],
      [{ ref: null }],
      [{ ref: null, utm: null }],
      [{ ref: null, utm: {} }],
      [{ ref: null, utm: { source: '   ' } }],
      [{ ref: null, via: '7K3QXMT' }],
    ])('never costs a conversion because it is empty: %j', (inline_ref) => {
      expect(stage(inline_ref).error).toBeUndefined();
    });

    it('leaves nothing of a blank utm, so that the pipeline sees it as empty', () => {
      expect(isNonEmptyUtm(stage({ ref: null, utm: { source: '   ' } }).data?.inline_ref?.utm)).toBe(false);
    });

    it.each([
      [{}],
      [{ ref: '' }],
      [{ ref: 'x'.repeat(129) }],
      [{ ref: null, via: '' }],
      [{ ref: null, utm: { source: EMAIL } }],
      [{ ref: null, utm: { source: EMAIL.replace('@', '%40') } }],
      [{ ref: null, utm: { source: 'a\nb' } }],
      [{ ref: null, utm: { id: 'x' } }],
      [{ ref: null, arrived_at: 'yesterday' }],
      [{ ref: null, source: 'x' }],
    ])('still rejects what is malformed or carries contact data: %j', (inline_ref) => {
      expect(stage(inline_ref).success).toBe(false);
    });
  });

  it('bounds self_reported_source and rejects control characters in it', () => {
    const stage = (self_reported_source: unknown) => StageEnteredPayloadSchema.safeParse({ ...stageEntered, self_reported_source }).success;
    for (const value of [undefined, null, 'A friend told me', 'Caf\u00e9 \u{1f389}', 'x'.repeat(256)]) expect(stage(value)).toBe(true);
    for (const value of ['x'.repeat(257), 'a\nb', 'a\u0000b', 'a\u007fb', 'a\u0085b', 7]) expect(stage(value)).toBe(false);
  });

  it('rejects an empty instance_key and unknown state actions', () => {
    expect(accepts('stage.entered', { ...stageEntered, instance_key: '' })).toBe(false);
    expect(accepts('stage.entered', { ...stageEntered, state_action: 'approved' })).toBe(false);
  });
});

describe('daily totals', () => {
  it('requires every error counter, a real timezone and non-negative integers', () => {
    const { rate_limited: _omitted, ...partialErrors } = dailyTotals.error_counts;
    for (const invalid of [
      { error_counts: partialErrors },
      { error_counts: { ...dailyTotals.error_counts, other: 1 } },
      { timezone: 'Mars/Olympus' },
      { timezone: '+05:00' },
      { arrivals_count: -1 },
      { binds_count: 1.5 },
      { stage_counts: { purchased: { ...counts, active: undefined } } },
      { day: '2026-02-29' },
    ]) {
      expect(accepts('daily_totals', { ...dailyTotals, ...invalid })).toBe(false);
    }
  });
});

describe('utm', () => {
  it('trims, lowercases source, medium and campaign, and drops empty values', () => {
    expect(normalizeUtm({ source: ' News ', medium: 'EMAIL', campaign: 'Fall', content: ' Hero A ', term: ' ' })).toEqual({
      source: 'news',
      medium: 'email',
      campaign: 'fall',
      content: 'Hero A',
    });
    expect(isNonEmptyUtm(normalizeUtm({ term: ' ' }))).toBe(false);
  });

  it('rejects control characters, emails, overlong values and unknown keys', () => {
    for (const utm of [
      { source: 'a\nb' },
      { source: 'news\u0000' },
      { content: EMAIL },
      { term: EMAIL.replace('@', '%40') },
      { source: 'x'.repeat(129) },
      { id: 'x' },
    ]) {
      expect(UtmSchema.safeParse(utm).success).toBe(false);
    }
    expect(UtmSchema.safeParse({ source: ` ${'x'.repeat(128)} ` }).success).toBe(true);
  });

  it('stays fast on very long input', () => {
    const started = performance.now();
    expect(UtmSchema.safeParse({ source: 'x'.repeat(1_000_000) }).success).toBe(false);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('batch envelope', () => {
  const event = envelope('arrival', arrival);
  const batch = { schema_version: 1, program_key: 'summit-2027', batch_id: ID, sent_at: NOW, events: [event] };

  it('accepts 1..500 events', () => {
    for (const schema of [IngestBatchRequestSchema, IngestBatchShellSchema]) {
      expect(schema.safeParse(batch).success).toBe(true);
      expect(schema.safeParse({ ...batch, events: Array(500).fill(event) }).success).toBe(true);
      expect(schema.safeParse({ ...batch, events: Array(501).fill(event) }).success).toBe(false);
      expect(schema.safeParse({ ...batch, events: [] }).success).toBe(false);
      expect(schema.safeParse({ ...batch, schema_version: 2 }).success).toBe(false);
      expect(schema.safeParse({ ...batch, org_id: ID }).success).toBe(false);
    }
  });

  it('requires a lowercase UUIDv7 batch id', () => {
    for (const batch_id of [ID.replace('-7000-', '-4000-'), ID.replace(/1$/, 'a').toUpperCase()]) {
      expect(IngestBatchRequestSchema.safeParse({ ...batch, batch_id }).success).toBe(false);
    }
  });

  it('lets the shell carry a bad event so it can be rejected on its own', () => {
    const mixed = { ...batch, events: [event, { nonsense: true }] };
    expect(IngestBatchShellSchema.safeParse(mixed).success).toBe(true);
    expect(IngestBatchRequestSchema.safeParse(mixed).success).toBe(false);
  });

  it('describes responses with frozen reason codes only', () => {
    const response = (reason_code: string) => ({
      batch_id: ID,
      received_at: NOW,
      summary: { accepted: 0, duplicate: 0, rejected: 1 },
      results: [{ index: 0, event_id: EVENT_ID, status: 'rejected', reason_code, retryable: false }],
    });
    for (const code of REASON_CODES) expect(IngestBatchResponseSchema.safeParse(response(code)).success).toBe(true);
    expect(IngestBatchResponseSchema.safeParse(response('nope')).success).toBe(false);
  });
});

describe('edge batch items', () => {
  const item = {
    event_id: EVENT_ID,
    org_id: ID,
    program_id: ID,
    host_id: ID,
    placement_ref_id: PLACEMENT,
    ref_code: '7K3QXMT',
    click_id: CLICK_ID,
    is_nurture: false,
    click_origin: 'edge_redirect',
    ref_integrity: 'signed_click',
    registry_status: 'verified',
    traffic_class: 'human',
    device_class: 'desktop',
    via_ref: null,
    carry: false,
    occurred_at: NOW,
  };
  const miss = { ...item, org_id: null, program_id: null, placement_ref_id: null, click_id: null, ref_integrity: null };
  const ok = (value: object) => EdgeBatchItemSchema.safeParse(value).success;

  it('accepts matched clicks and tenantless KV misses', () => {
    expect(ok(item)).toBe(true);
    expect(ok(miss)).toBe(true);
  });

  it('rejects carry, origin arrivals, client-supplied provenance and signed refs without an org', () => {
    expect(ok({ ...item, carry: true })).toBe(false);
    expect(ok({ ...item, click_origin: 'origin_arrival' })).toBe(false);
    expect(ok({ ...item, provenance: 'edge_measured' })).toBe(false);
    expect(ok({ ...item, ref_integrity: 'origin_signed' })).toBe(false);
    expect(ok({ ...miss, click_id: CLICK_ID })).toBe(false);
    expect(ok({ ...miss, program_id: ID })).toBe(false);
    expect(ok({ ...miss, ref_integrity: 'signed_click' })).toBe(false);
  });

  it('names a tenant completely or not at all', () => {
    for (const field of ['org_id', 'program_id', 'placement_ref_id']) {
      expect(ok({ ...item, [field]: null }), `hit without ${field}`).toBe(false);
      expect(ok({ ...miss, [field]: ID }), `miss with ${field}`).toBe(false);
    }
    expect(ok({ ...miss, ref_integrity: 'registry_bare' })).toBe(false);
    expect(ok({ ...miss, is_nurture: true })).toBe(false);
    // A retired binding is still a hit: its tenant is known although nothing was minted.
    expect(ok({ ...item, click_id: null, ref_integrity: null, registry_status: 'retired' })).toBe(true);
  });

  it('caps a batch at 100 items', () => {
    expect(EdgeBatchRequestSchema.safeParse({ events: Array(100).fill(item) }).success).toBe(true);
    expect(EdgeBatchRequestSchema.safeParse({ events: Array(101).fill(item) }).success).toBe(false);
  });
});

describe('dedupe keys', () => {
  const byEvent = { connectorId: 'c1', eventId: 'e1' };

  it('uses the UTC month of occurred_at', () => {
    expect(bucketMonth('2026-10-31T23:59:59.999Z')).toBe('2026-10-01');
    expect(bucketMonth('2026-10-31T20:00:00-07:00')).toBe('2026-11-01');
    expect(() => bucketMonth('2026-10-31T20:00:00')).toThrow();
  });

  it.each([
    [edgeArrivalDedupeKey({ placementRefId: 'p1', clickId: 'k1', eventId: 'e1' }), 'edge', 'arr:p1:k1'],
    [edgeArrivalDedupeKey({ placementRefId: null, clickId: null, eventId: 'e1' }), 'edge', 'arr:unk:e1'],
    [originArrivalDedupeKey({ connectorId: 'c1', clickId: 'k1', eventId: 'e1' }), 'origin:c1', 'arr:k1:first'],
    [originArrivalDedupeKey({ connectorId: 'c1', clickId: null, eventId: 'e1' }), 'origin:c1', 'arr:e1:first'],
    [touchBoundDedupeKey(byEvent), 'ingest:c1', 'tb:e1'],
    [stageEnteredDedupeKey(byEvent), 'ingest:c1', 'se:e1'],
    [stageProgressDedupeKey(byEvent), 'ingest:c1', 'sp:e1'],
    [dailyTotalsDedupeKey(byEvent), 'ingest:c1', 'dt:e1'],
    [subjectDeletedDedupeKey(byEvent), 'ingest:c1', 'sd:e1'],
    [sendgridDedupeKey({ connectionId: 'n1', sgEventId: 's1' }), 'sendgrid:n1', 's1'],
  ])('builds %o', (key, source_namespace, dedupe_key) => {
    expect(key).toEqual({ source_namespace, dedupe_key });
  });

  it('counts one carry per placement, click and UTC hour', () => {
    const carry = (occurredAt: string, placementRefId: string | null = 'p1') =>
      carryDedupeKey({ placementRefId, refCode: '7K3QXMT', clickId: 'k1', occurredAt });
    expect(carry('2026-10-01T12:59:59Z')).toEqual({
      source_namespace: 'core:carry',
      dedupe_key: 'carry:p1:k1:2026100112',
    });
    expect(carry('2026-10-01T05:00:00-07:00')).toEqual(carry('2026-10-01T12:59:59Z'));
    expect(carry('2026-10-01T13:00:00Z')).not.toEqual(carry('2026-10-01T12:59:59Z'));
    expect(carry(NOW, null).dedupe_key).toBe('carry:unk:7K3QXMT:k1:2026100112');
  });

  it('hashes the ledger hash and campaign into reminder keys', async () => {
    const input = new TextEncoder().encode('el_v1_abc:deadline_week');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
    const expected = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
    expect(
      reminderAssignedDedupeKey({ connectorId: 'c1', runId: 'r1', ledgerHash: 'el_v1_abc', campaignKey: 'deadline_week' }),
    ).toEqual({ source_namespace: 'ingest:c1', dedupe_key: `ra:r1:${expected}` });
  });
});
