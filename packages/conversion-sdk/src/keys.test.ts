import { describe, expect, it } from 'vitest';
import { activeKey, verificationKey } from './keys';
import { keyEntry, keyring, randomKey } from './testing/fixtures';

const at = (iso: string) => Date.parse(iso) / 1000;
const START = '2026-02-01T00:00:00Z';
const END = '2026-05-01T00:00:00Z';

describe('verificationKey', () => {
  const key = randomKey();
  const ring = keyring(3, key, { valid_from: START, verify_until: END });

  it('returns the key bytes until verify_until', () => {
    expect(verificationKey(ring, 3, at(END) - 1)).toEqual(key);
    expect(verificationKey(ring, 3, at(END))).toBeNull();
  });

  it('keeps a key without an end date', () => {
    expect(verificationKey(keyring(3, key), 3, at('2099-01-01T00:00:00Z'))).toEqual(key);
  });

  it('knows no other kid, and nothing at all without a ring', () => {
    expect(verificationKey(ring, 4, at(START))).toBeNull();
    expect(verificationKey(undefined, 3, at(START))).toBeNull();
  });
});

describe('activeKey', () => {
  const key = randomKey();
  const ring = keyring(3, key, { valid_from: START, verify_until: END });

  it('returns the active key, not merely any key of the ring', () => {
    const rotated = { active_kid: 3, keys: { ...ring.keys, '2': keyEntry() } };
    expect(activeKey(rotated, at(START))).toEqual({ kid: 3, key });
  });

  it('throws before valid_from and from verify_until on', () => {
    expect(() => activeKey(ring, at(START) - 1)).toThrow('not usable');
    expect(() => activeKey(ring, at(END))).toThrow('not usable');
  });
});
