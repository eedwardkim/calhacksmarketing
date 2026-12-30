// V3 §8 #5. The strict check for every URL that a short link may send a visitor to.
//
// This file exists twice, in packages/edge-client/src and in apps/edge/src: the Node publisher and the
// Workers redirect must judge a URL identically, and neither runtime may import the other. A test in
// apps/edge compares the two copies byte for byte. It is purely static, because nothing here connects.

export type DestinationUrlRejection =
  | 'malformed'
  | 'too_long'
  | 'unsafe_character'
  | 'userinfo'
  | 'fragment'
  | 'port'
  | 'host'
  | 'private_address'
  | 'encoded_path'
  | 'nested_next';

export type DestinationUrlResult = { ok: true; url: URL } | { ok: false; reason: DestinationUrlRejection };

const MAX_URL_LENGTH = 2048;
const UNSAFE_CHARACTER = /[\s\\\p{Cc}]/u;
const RAW_PARTS = /^https:\/\/([^/?#]+)([^?#]*)/i;
const ENCODED_PATH_SYNTAX = /%(?:2f|5c|2e)/i;
const DOT_SEGMENT = /(?:^|\/)\.{1,2}(?:\/|$)/;
const INTERNAL_NAME = /(?:^|\.)(?:localhost|local|internal|localdomain|home\.arpa)$/;

export function checkDestinationUrl(raw: string): DestinationUrlResult {
  if (raw.length > MAX_URL_LENGTH) return reject('too_long');
  // The parser drops or rewrites these characters without a word, so they are refused, not normalized.
  if (UNSAFE_CHARACTER.test(raw)) return reject('unsafe_character');
  // Read from the raw text: the parser hides empty userinfo and fragments, and resolves %2e%2e.
  const [, authority = '', rawPath = ''] = RAW_PARTS.exec(raw) ?? [];
  if (authority === '') return reject('malformed');
  if (authority.includes('@')) return reject('userinfo');
  if (raw.includes('#')) return reject('fragment');
  if (!URL.canParse(raw)) return reject('malformed');

  const url = new URL(raw);
  if (url.port !== '') return reject('port');
  // Exact host in punycode form. Every other spelling, such as a decimal IPv4, is refused.
  if (authority.replace(/:(?:443)?$/, '').toLowerCase() !== url.hostname) return reject('host');
  const literal = ipLiteral(url.hostname);
  if (literal !== null && !isPublicAddress(literal)) return reject('private_address');
  if (literal === null && !isPublicName(url.hostname)) return reject('host');

  if (ENCODED_PATH_SYNTAX.test(rawPath) || DOT_SEGMENT.test(rawPath)) return reject('encoded_path');
  if (hasNextParam(url.searchParams)) return reject('nested_next');
  return { ok: true, url };
}

function reject(reason: DestinationUrlRejection): DestinationUrlResult {
  return { ok: false, reason };
}

/** Names arrive decoded, so ?%6eext= is found too. The value does not matter: an allowed host must not forward. */
function hasNextParam(params: URLSearchParams): boolean {
  let found = false;
  params.forEach((_value, name) => {
    if (name.toLowerCase() === 'next') found = true;
  });
  return found;
}

function isPublicName(hostname: string): boolean {
  const labels = hostname.split('.');
  return labels.length > 1 && !labels.includes('') && !INTERNAL_NAME.test(hostname);
}

function ipLiteral(hostname: string): string | null {
  if (hostname.startsWith('[')) return hostname.slice(1, -1);
  return parseIpv4(hostname) ? hostname : null;
}

// --- Addresses

interface AddressRange {
  readonly base: readonly number[];
  readonly bits: number;
}

const BLOCKED_IPV4 = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '168.63.129.16/32', // public by number, but a virtual IP of the cloud platform on every VM
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
].map(parseRange);

// Mapped, loopback, link-local, unique-local and NAT64 addresses all lie outside global unicast.
const GLOBAL_UNICAST = parseRange('2000::/3');
// Teredo and other special-purpose space, documentation, and 6to4.
const BLOCKED_IPV6 = ['2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20'].map(parseRange);

function isPublicAddress(address: string): boolean {
  const ipv4 = parseIpv4(address);
  if (ipv4) return !BLOCKED_IPV4.some((range) => inRange(ipv4, range));
  const ipv6 = parseIpv6(address);
  return ipv6 !== null && inRange(ipv6, GLOBAL_UNICAST) && !BLOCKED_IPV6.some((range) => inRange(ipv6, range));
}

function inRange(bytes: readonly number[], { base, bits }: AddressRange): boolean {
  return base.every((byte, i) => {
    const ignoredBits = 8 - Math.min(8, Math.max(0, bits - i * 8));
    return byte >> ignoredBits === (bytes[i] ?? -1) >> ignoredBits;
  });
}

function parseRange(cidr: string): AddressRange {
  const [address = '', bits] = cidr.split('/');
  const base = parseIpv4(address) ?? parseIpv6(address);
  if (!base) throw new RangeError('invalid address range');
  return { base, bits: Number(bits) };
}

function parseIpv4(text: string): number[] | null {
  const octets = text.split('.');
  if (octets.length !== 4 || !octets.every((octet) => /^(?:0|[1-9]\d{0,2})$/.test(octet))) return null;
  const bytes = octets.map(Number);
  return bytes.every((byte) => byte <= 255) ? bytes : null;
}

/** Only the form the URL parser prints: hexadecimal groups with at most one "::". */
function parseIpv6(text: string): number[] | null {
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const [head = [], tail = []] = halves.map((half) => (half === '' ? [] : half.split(':')));
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...new Array<string>(missing).fill('0'), ...tail];
  if (!groups.every((group) => /^[0-9a-f]{1,4}$/i.test(group))) return null;
  return groups.flatMap((group) => {
    const value = Number.parseInt(group, 16);
    return [value >> 8, value & 0xff];
  });
}
