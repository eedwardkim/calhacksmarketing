import {
  isFreshTimestamp, parseDeliveryEvents, SENDGRID_SIGNATURE_HEADER, SENDGRID_TIMESTAMP_HEADER, verifySendgridSignature,
} from '@waggle/connectors-sendgrid';
import { normalizeMessageId } from '@waggle/connectors-sendgrid/message-id-hash';
import { describe, expect, it } from 'vitest';
import { createSendgridSimulator, type SignedMailDelivery } from './sendgrid';

const now = new Date('2026-10-01T12:00:00.000Z');
const provider = createSendgridSimulator({ now: () => now });
const mailing = provider.mailing({ recipients: 3, categories: ['newsletter', 'october'] });

function verify({ headers, body }: SignedMailDelivery, publicKeyPem = provider.publicKeyPem): boolean {
  return verifySendgridSignature({
    publicKeyPem, rawBody: body, signatureB64: headers[SENDGRID_SIGNATURE_HEADER] ?? '', timestamp: headers[SENDGRID_TIMESTAMP_HEADER] ?? '',
  });
}

describe('createSendgridSimulator', () => {
  it('signs a delivery that the webhook accepts', () => {
    const delivery = provider.deliver(mailing);
    expect(verify(delivery)).toBe(true);
    expect(isFreshTimestamp(delivery.headers[SENDGRID_TIMESTAMP_HEADER] ?? null, now)).toBe(true);
    expect(JSON.parse(Buffer.from(delivery.body).toString())).toEqual(mailing);
  });

  it('signs these bytes with this key only', () => {
    const delivery = provider.deliver(mailing);
    expect(verify({ ...delivery, body: Uint8Array.from([...delivery.body, 0x20]) })).toBe(false);
    expect(verify(delivery, createSendgridSimulator().publicKeyPem)).toBe(false);
  });

  it('sends personal events and details that the webhook has to drop', () => {
    expect(mailing.map(({ event }) => event)).toEqual(['delivered', 'open', 'click', 'delivered', 'open', 'click', 'bounce']);
    const { records, dropped } = parseDeliveryEvents(mailing, { allowedCategories: ['october'], now });
    expect(records.map(({ type }) => type)).toEqual(['delivered', 'delivered', 'bounce']);
    expect(dropped).toBe(4);
    expect(parseDeliveryEvents(mailing, { allowedCategories: ['invoices'], now }).records).toEqual([]);
  });

  it('gives every event its own id and all copies of a message a shared one', () => {
    expect(new Set(mailing.map(({ sg_event_id }) => sg_event_id)).size).toBe(mailing.length);
    expect(new Set(mailing.map(({ sg_message_id }) => sg_message_id)).size).toBe(3);
    expect(new Set(mailing.map(({ sg_message_id }) => normalizeMessageId(sg_message_id))).size).toBe(1);
  });
});
