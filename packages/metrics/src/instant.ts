import { STALL_THRESHOLD_DEFAULT_H } from '@waggle/contracts';

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

/** Rejects unparsable timestamps, whose NaN would otherwise make every comparison quietly false. */
export function parseInstant(value: string): number {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new RangeError('invalid timestamp');
  return ms;
}

/** Shared by the warmth ladder and the reconciliation strip: exactly 48 hours is still active. */
export function isStalled(lastActiveAt: string, now: string): boolean {
  return parseInstant(now) - parseInstant(lastActiveAt) > STALL_THRESHOLD_DEFAULT_H * HOUR_MS;
}
