import { bytesToHex } from '@noble/hashes/utils.js';
import { effectiveHmacKeyVersion, ExternalSubjectIdSchema, type SubjectHmacKeyring } from '@waggle/contracts';
import { describe, expect, it } from 'vitest';
import { allExternalSubjectIds, deriveExternalSubjectId } from './subject';
import { keyEntry, randomKey, webCryptoHmac } from './testing/fixtures';

const keys = { v1: randomKey(), v2: randomKey(), v10: randomKey() };
const ring: SubjectHmacKeyring = {
  active_version: 'v2',
  keys: { v1: keyEntry(keys.v1, { verify_until: '2026-02-01T00:00:00Z' }), v2: keyEntry(keys.v2), v10: keyEntry(keys.v10) },
};
const NAMESPACE = 'origin.example';

async function expectedId(version: keyof typeof keys, userId: string): Promise<string> {
  const digest = await webCryptoHmac(keys[version], ['waggle.subject.v1', NAMESPACE, userId].join('\u0000'));
  return `${version}_${bytesToHex(digest)}`;
}

describe('deriveExternalSubjectId', () => {
  it('matches an independent HMAC under the active key', async () => {
    const subject = deriveExternalSubjectId(ring, NAMESPACE, 'user-42');
    expect(subject).toEqual({ externalSubjectId: await expectedId('v2', 'user-42'), hmacKeyVersion: 2 });
    expect(ExternalSubjectIdSchema.safeParse(subject.externalSubjectId).success).toBe(true);
    expect(effectiveHmacKeyVersion(subject.externalSubjectId, subject.hmacKeyVersion)).toBe(2);
  });

  it('uses the requested key version', async () => {
    expect(deriveExternalSubjectId(ring, NAMESPACE, 'user-42', 'v10')).toEqual({
      externalSubjectId: await expectedId('v10', 'user-42'), hmacKeyVersion: 10,
    });
    expect(() => deriveExternalSubjectId(ring, NAMESPACE, 'user-42', 'v3')).toThrow(RangeError);
    expect(() => deriveExternalSubjectId(ring, NAMESPACE, 'user-42', 'constructor')).toThrow(RangeError);
  });

  it('separates users and namespaces', () => {
    const ids = [
      deriveExternalSubjectId(ring, 'a', 'b'), deriveExternalSubjectId(ring, 'a', 'c'), deriveExternalSubjectId(ring, 'ab', 'b'),
    ].map((subject) => subject.externalSubjectId);
    expect(new Set(ids).size).toBe(3);
  });

  it('refuses an email address and does not repeat it', () => {
    const address = 'person@example.invalid';
    let message = '';
    try {
      deriveExternalSubjectId(ring, NAMESPACE, address);
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain('RangeError');
    expect(message).not.toContain(address);
  });

  it.each([['', 'user-42'], ['Upper', 'user-42'], ['a\u0000b', 'user-42'], ['n'.repeat(65), 'user-42'], [NAMESPACE, '']])(
    'refuses namespace %j with user id %j',
    (namespace, userId) => {
      expect(() => deriveExternalSubjectId(ring, namespace, userId)).toThrow(RangeError);
    },
  );
});

describe('allExternalSubjectIds', () => {
  it('covers every key, including one that is past verify_until', async () => {
    expect(allExternalSubjectIds(ring, NAMESPACE, 'user-42')).toEqual([
      { externalSubjectId: await expectedId('v10', 'user-42'), hmacKeyVersion: 10 },
      { externalSubjectId: await expectedId('v2', 'user-42'), hmacKeyVersion: 2 },
      { externalSubjectId: await expectedId('v1', 'user-42'), hmacKeyVersion: 1 },
    ]);
  });
});
