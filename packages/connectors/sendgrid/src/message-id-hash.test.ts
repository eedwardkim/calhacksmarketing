import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { messageIdHash } from './index';

const key = randomBytes(32);
const ids = { orgId: randomUUID(), connectionId: randomUUID(), sgMessageId: '14c5d75ce93.dfd.64b469' };

describe('messageIdHash', () => {
  it('is the canonical formula, byte for byte', () => {
    const nul = Buffer.from([0]);
    const message = Buffer.concat([
      Buffer.from('waggle.sgmsg.v1'), nul, Buffer.from(ids.orgId), nul, Buffer.from(ids.connectionId), nul, Buffer.from(ids.sgMessageId),
    ]);
    expect(messageIdHash(key, ids)).toBe(createHmac('sha256', key).update(message).digest('hex'));
    expect(messageIdHash(key, ids)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('gives every recipient event of one message the same hash', () => {
    const suffixes = ['.filter0001.16648.5515E0B88.0', '.filterdrecv-5f8b-1-2.0', '.filter', '.filter1.filter2'];
    for (const suffix of suffixes) expect(messageIdHash(key, { ...ids, sgMessageId: ids.sgMessageId + suffix })).toBe(messageIdHash(key, ids));
    expect(messageIdHash(key, { ...ids, sgMessageId: `${ids.sgMessageId}filter` })).not.toBe(messageIdHash(key, ids));
  });

  it('ignores the letter case of the ids it is scoped to', () => {
    const upper = { ...ids, orgId: ids.orgId.toUpperCase(), connectionId: ids.connectionId.toUpperCase() };
    expect(messageIdHash(key, upper)).toBe(messageIdHash(key, ids));
  });

  it('separates keys, tenants, connections and messages', () => {
    const hashes = [
      messageIdHash(key, ids),
      messageIdHash(randomBytes(32), ids),
      messageIdHash(key, { ...ids, orgId: randomUUID() }),
      messageIdHash(key, { ...ids, connectionId: randomUUID() }),
      messageIdHash(key, { ...ids, orgId: ids.connectionId, connectionId: ids.orgId }),
      messageIdHash(key, { ...ids, sgMessageId: 'other' }),
    ];
    expect(new Set(hashes).size).toBe(hashes.length);
  });
});
