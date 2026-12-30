import { CLOCK_SKEW_MAX_S, MESSAGE_HASH_TTL_D } from '@waggle/contracts/constants';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DeliveryBodyError, parseDeliveryEvents } from './index';

const now = new Date('2026-07-01T12:00:00.000Z');
const nowSeconds = now.getTime() / 1000;
const options = { allowedCategories: ['spring', 'welcome'], now };

const sent = {
  event: 'delivered',
  category: 'spring',
  timestamp: nowSeconds - 60,
  sg_event_id: 'ZGVsaXZlcmVkLTA',
  sg_message_id: '14c5d75ce93.dfd.64b469.filter0001.16648.5515E0B88.0',
};
const kept = (overrides: Record<string, unknown>) => parseDeliveryEvents([{ ...sent, ...overrides }], options).records[0];

describe('parseDeliveryEvents', () => {
  it('builds a record of exactly four fields', () => {
    const personal = {
      email: 'person@example.invalid', ip: '192.0.2.44', useragent: 'Synthetic/1.0', url: 'https://origin.example.invalid/?e=1',
      reason: '550 person@example.invalid unknown', 'smtp-id': '<id@example.invalid>', custom_arg: 'x',
    };
    expect(parseDeliveryEvents([{ ...sent, ...personal }], options)).toEqual({
      records: [{ sgEventId: sent.sg_event_id, type: 'delivered', occurredAt: '2026-07-01T11:59:00.000Z', sgMessageId: sent.sg_message_id }],
      dropped: 0,
    });
  });

  it.each(['delivered', 'bounce', 'dropped', 'spamreport', 'unsubscribe', 'group_unsubscribe', 'group_resubscribe'])('keeps %s', (event) => {
    expect(kept({ event })?.type).toBe(event);
  });

  it.each([['open'], ['click'], ['processed'], ['deferred'], ['Delivered'], ['constructor'], [''], [null], [undefined], [['delivered']]])(
    'drops the event type %j', (event) => {
      expect(kept({ event })).toBeUndefined();
    },
  );

  it.each([['spring'], [['spring']], [['other', 'welcome']], [[1, null, 'spring']]])('keeps the category %j', (category) => {
    expect(kept({ category })).toBeDefined();
  });

  it.each([[undefined], [null], [''], [[]], [['']], ['other'], [['other']], ['Spring'], [' spring'], [{ 0: 'spring' }], [[['spring']]], [1]])(
    'drops the category %j', (category) => {
      expect(kept({ category })).toBeUndefined();
    },
  );

  it('drops everything while no category is allowed', () => {
    const body = [sent, { ...sent, category: '' }, { ...sent, category: [] }];
    expect(parseDeliveryEvents(body, { allowedCategories: [], now })).toEqual({ records: [], dropped: 3 });
  });

  it.each([[undefined], [null], [''], [7], ['x'.repeat(513)], ['a\u0000b'], ['a\nb'], ['a\u0085b'], ['person@example.invalid'], ['person%40example.invalid'], ['a\ud800b']])(
    'drops the event id %j', (sg_event_id) => {
      expect(kept({ sg_event_id })).toBeUndefined();
    },
  );

  it('keeps an event id of 512 characters', () => {
    expect(kept({ sg_event_id: 'x'.repeat(512) })?.sgEventId).toHaveLength(512);
  });

  it('accepts whole seconds up to the clock skew ahead and younger than a message hash may live', () => {
    const oldest = nowSeconds - MESSAGE_HASH_TTL_D * 86_400 + 1;
    for (const timestamp of [nowSeconds, nowSeconds + CLOCK_SKEW_MAX_S, oldest]) expect(kept({ timestamp })).toBeDefined();
    for (const timestamp of [nowSeconds + CLOCK_SKEW_MAX_S + 1, oldest - 1, 0, -1, -1e15, 1e300, Number.NaN, nowSeconds - 0.5, String(nowSeconds), null, undefined]) {
      expect(kept({ timestamp })).toBeUndefined();
    }
  });

  it.each([[undefined], [null], [''], [5], ['.filter0001.1']])('keeps the event but not the message id %j', (sg_message_id) => {
    expect(kept({ sg_message_id })?.sgMessageId).toBeNull();
  });

  it('counts what it drops, including entries that are not events', () => {
    const { records, dropped } = parseDeliveryEvents([sent, null, 'x', 1, [], {}, { ...sent, event: 'open' }], options);
    expect([records.length, dropped]).toEqual([1, 6]);
  });

  it.each([[{}], [sent], ['[]'], [null], [undefined], [1]])('refuses a body that is not an array', (body) => {
    expect(() => parseDeliveryEvents(body, options)).toThrow(DeliveryBodyError);
  });

  it('accounts for every entry of any array without throwing', () => {
    const entry = fc.oneof(fc.jsonValue(), fc.record({
      event: fc.oneof(fc.constant('bounce'), fc.jsonValue()),
      category: fc.oneof(fc.constant('spring'), fc.jsonValue()),
      timestamp: fc.oneof(fc.constant(nowSeconds), fc.integer(), fc.double()),
      sg_event_id: fc.oneof(fc.string(), fc.jsonValue()),
      sg_message_id: fc.jsonValue(),
      email: fc.constant('person@example.invalid'),
    }, { requiredKeys: [] }));
    fc.assert(fc.property(fc.array(entry), (body) => {
      const { records, dropped } = parseDeliveryEvents(body, options);
      expect(records.length + dropped).toBe(body.length);
      for (const record of records) expect(Object.keys(record).sort()).toEqual(['occurredAt', 'sgEventId', 'sgMessageId', 'type']);
    }));
  });
});
