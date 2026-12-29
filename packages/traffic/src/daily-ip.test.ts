import { describe, expect, it } from 'vitest';
import { createTrafficClassifierPort } from './index';

const { hashDailyIp } = createTrafficClassifierPort();
const DAY = '2026-03-01';
const salt = crypto.getRandomValues(new Uint8Array(32));

describe('hashDailyIp', () => {
  it('is a stable lowercase SHA-256 that does not contain the address', async () => {
    const hash = await hashDailyIp('192.0.2.7', DAY, salt);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashDailyIp('192.0.2.7', DAY, Uint8Array.from(salt))).toBe(hash);
  });

  it('changes with the address, the day and the salt', async () => {
    const otherSalt = Uint8Array.from(salt, (byte) => byte ^ 1);
    const hashes = await Promise.all([
      hashDailyIp('192.0.2.7', DAY, salt),
      hashDailyIp('192.0.2.8', DAY, salt),
      hashDailyIp('192.0.2.7', '2026-03-02', salt),
      hashDailyIp('192.0.2.7', DAY, otherSalt),
    ]);
    expect(new Set(hashes).size).toBe(4);
  });

  it('never confuses the end of the salt with the text that follows it', async () => {
    const longerSalt = new Uint8Array([...salt, ...new TextEncoder().encode(`${DAY}\u0000x`)]);
    expect(await hashDailyIp('y', DAY, longerSalt)).not.toBe(await hashDailyIp(`x${DAY}\u0000y`, DAY, salt));
  });

  it.each([
    ['192.0.2.7', ' 192.0.2.7 '],
    ['192.0.2.7', '::ffff:192.0.2.7'],
    ['192.0.2.7', '::FFFF:c000:207'],
    ['2001:db8::1', '2001:0DB8:0000:0000:0000:0000:0000:0001'],
  ])('treats %s and %j as one address', async (canonical, spelling) => {
    expect(await hashDailyIp(spelling, DAY, salt)).toBe(await hashDailyIp(canonical, DAY, salt));
  });

  it.each([null, '', '  '])('has no hash for the missing address %j', async (rawIp) => {
    expect(await hashDailyIp(rawIp, DAY, salt)).toBeNull();
  });

  it.each(['', '2026-3-1', '20260301', '2026-02-30', '2026-03-01T00:00:00Z', ` ${DAY}`])('rejects the day %j', async (day) => {
    await expect(hashDailyIp('192.0.2.7', day, salt)).rejects.toThrow(RangeError);
  });

  it('rejects a short salt without repeating the address', async () => {
    const error: unknown = await hashDailyIp('192.0.2.7', DAY, salt.subarray(0, 15)).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(RangeError);
    expect(String(error)).not.toContain('192.0.2.7');
    await expect(hashDailyIp('192.0.2.7', DAY, salt.subarray(0, 16))).resolves.not.toBeNull();
  });
});
