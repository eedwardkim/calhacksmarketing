import { describe, expect, it } from 'vitest';
import { toEpochMicros } from './instant';

describe('toEpochMicros', () => {
  it.each([
    ['1970-01-01T00:00:00Z', 0n],
    ['1970-01-01T00:00:01.5Z', 1_500_000n],
    ['1970-01-01T00:00:00.000001Z', 1n],
    ['1970-01-01T00:00:00.123456Z', 123_456n],
    ['1970-01-01T02:00:00.000001+02:00', 1n],
    ['1969-12-31T19:00:00-05:00', 0n],
    ['1969-12-31T23:59:59.999999Z', -1n],
    ['1970-01-01T00:01Z', 60_000_000n],
    ['1970-01-01T00:00:00.1234569Z', 123_456n],
  ])('reads %s', (iso, micros) => {
    expect(toEpochMicros(iso)).toBe(micros);
  });

  it.each(['', 'yesterday', '2026-10-01', '2026-10-01T12:00:00', '2026-13-01T12:00:00Z', '2026-10-01 12:00:00+00'])(
    'rejects %j instead of guessing a timezone or a date',
    (iso) => {
      expect(() => toEpochMicros(iso)).toThrow(RangeError);
    },
  );
});
