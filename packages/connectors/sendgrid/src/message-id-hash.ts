import { createHmac } from 'node:crypto';

/** Every recipient event of one message carries its own ".filter..." suffix after the shared id. */
export function normalizeMessageId(sgMessageId: string): string {
  return sgMessageId.split('.filter')[0] ?? '';
}

/** The canonical sg_message_id_hash formula of V3 §4.4. The raw id is never stored. */
export function messageIdHash(
  key: Uint8Array,
  { orgId, connectionId, sgMessageId }: { orgId: string; connectionId: string; sgMessageId: string },
): string {
  return createHmac('sha256', key)
    .update(`waggle.sgmsg.v1\0${orgId.toLowerCase()}\0${connectionId.toLowerCase()}\0${normalizeMessageId(sgMessageId)}`, 'utf8')
    .digest('hex');
}
