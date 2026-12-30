import { bytesToHex, concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { CalendarDaySchema } from '@waggle/contracts';

const DOMAIN_TAG = utf8ToBytes('waggle.daily_ip.v1\0');
const MIN_SALT_BYTES = 16;

/**
 * Pseudonym of an address for per-isolate rate limits (V3 §3.2, §3.4). The IPv4 space is small enough to
 * enumerate, so only a secret salt that changes daily keeps the hash from being reversed or linked.
 */
export async function hashDailyIp(rawIp: string | null, dayUtc: string, saltBytes: Uint8Array): Promise<string | null> {
  if (!CalendarDaySchema.safeParse(dayUtc).success) throw new RangeError('dayUtc must be a calendar day (YYYY-MM-DD)');
  if (saltBytes.length < MIN_SALT_BYTES) throw new RangeError(`the salt needs at least ${MIN_SALT_BYTES} bytes`);
  const ip = normalizeIp(rawIp ?? '');
  if (ip === '') return null;
  // The salt is arbitrary bytes, so its length goes first. The day has a fixed length.
  const saltLength = new Uint8Array(4);
  new DataView(saltLength.buffer).setUint32(0, saltBytes.length);
  const input = concatBytes(DOMAIN_TAG, saltLength, saltBytes, utf8ToBytes(`${dayUtc}\0${ip}`));
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', input)));
}

/** One spelling per address: proxies differ in IPv6 case, zero compression and the IPv4-mapped form. */
function normalizeIp(rawIp: string): string {
  const ip = rawIp.trim().toLowerCase();
  if (!ip.includes(':') || !URL.canParse(`http://[${ip}]`)) return ip;
  const ipv6 = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ipv6);
  if (!mapped) return ipv6;
  return mapped
    .slice(1)
    .map((group) => parseInt(group, 16))
    .flatMap((group) => [group >> 8, group & 0xff])
    .join('.');
}
