import { UNKNOWN_NEW_RATE_HOST_MIN, UNKNOWN_NEW_RATE_IP_MIN } from '@waggle/contracts/constants';
import type { TrafficClassifierPort } from '@waggle/contracts/ports';

export type AllowUnknownRef = (hostId: string, rawIp: string | null, nowMs: number) => Promise<boolean>;

/**
 * Keeps someone who guesses codes from filling the queue (V3 §3.4). Best effort: each isolate counts for
 * itself, and the zone's WAF rule is the real limit. An address exists here only as a hash under a random
 * salt that lives in memory for one day.
 */
export function createUnknownRefLimiter(hashDailyIp: TrafficClassifierPort['hashDailyIp']): AllowUnknownRef {
  const counts = new Map<string, number>();
  let minute = -1;
  let salt = { day: '', bytes: new Uint8Array() };

  const isFull = (key: string, limit: number) => (counts.get(key) ?? 0) >= limit;
  const add = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);

  return async (hostId, rawIp, nowMs) => {
    const currentMinute = Math.floor(nowMs / 60_000);
    if (currentMinute !== minute) {
      minute = currentMinute;
      counts.clear();
    }
    const day = new Date(nowMs).toISOString().slice(0, 10);
    // Workers cannot create random values before the first request.
    if (salt.day !== day) salt = { day, bytes: crypto.getRandomValues(new Uint8Array(32)) };

    const host = `host:${hostId}`;
    // Checked first, so that the number of addresses kept per minute stays bounded.
    if (isFull(host, UNKNOWN_NEW_RATE_HOST_MIN)) return false;
    const ip = `ip:${await hashOrNull(hashDailyIp, rawIp, day, salt.bytes)}`;
    if (ip !== 'ip:null') {
      if (isFull(ip, UNKNOWN_NEW_RATE_IP_MIN)) return false;
      add(ip);
    }
    if (isFull(host, UNKNOWN_NEW_RATE_HOST_MIN)) return false;
    add(host);
    return true;
  };
}

async function hashOrNull(hash: TrafficClassifierPort['hashDailyIp'], rawIp: string | null, day: string, salt: Uint8Array): Promise<string | null> {
  try {
    return await hash(rawIp, day, salt);
  } catch {
    // The limit per host still applies. Nothing is logged, because the error might quote the address.
    return null;
  }
}
