// V3 §8 #5. SSRF guard for URLs that connectors call. Platform neutral: the caller injects DNS.

/** Every address of a name, A and AAAA alike. */
export type HostResolver = (hostname: string) => Promise<readonly string[]>;

const URL_MESSAGES = {
  invalid_url: 'outbound URL is not an acceptable https URL',
  host_not_allowed: 'outbound URL host is not allowed',
  path_not_allowed: 'outbound URL path is not allowed',
  private_address: 'outbound URL host is not a public address',
  unresolvable_host: 'outbound URL host could not be resolved',
} as const;

export type OutboundUrlErrorCode = keyof typeof URL_MESSAGES;

export class OutboundUrlError extends Error {
  readonly code: OutboundUrlErrorCode;

  constructor(code: OutboundUrlErrorCode) {
    super(URL_MESSAGES[code]);
    this.name = 'OutboundUrlError';
    this.code = code;
  }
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

const IPV4_MAPPED = parseRange('::ffff:0:0/96');
const GLOBAL_UNICAST = parseRange('2000::/3');
// Special-purpose, documentation and 6to4 space. The first and third can tunnel to an arbitrary IPv4.
const BLOCKED_IPV6 = ['2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20'].map(parseRange);

/** False for anything that is not one canonical address, so an unknown spelling is never trusted. */
export function isPublicAddress(ip: string): boolean {
  const ipv4 = parseIpv4(ip);
  if (ipv4) return isPublicIpv4(ipv4);
  const ipv6 = parseIpv6(ip);
  if (!ipv6) return false;
  if (inRange(ipv6, IPV4_MAPPED)) return isPublicIpv4(ipv6.slice(12));
  return inRange(ipv6, GLOBAL_UNICAST) && !BLOCKED_IPV6.some((range) => inRange(ipv6, range));
}

function isPublicIpv4(bytes: readonly number[]): boolean {
  return !BLOCKED_IPV4.some((range) => inRange(bytes, range));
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

/** Four decimal octets. A leading zero is refused because some parsers read it as octal. */
function parseIpv4(text: string): number[] | null {
  const octets = text.split('.');
  if (octets.length !== 4 || !octets.every((octet) => /^(?:0|[1-9]\d{0,2})$/.test(octet))) return null;
  const bytes = octets.map(Number);
  return bytes.every((byte) => byte <= 255) ? bytes : null;
}

function parseIpv6(text: string): number[] | null {
  const [left = '', right, ...rest] = text.split('::');
  if (rest.length > 0) return null;
  const head = parseGroups(left, right === undefined);
  const tail = right === undefined ? [] : parseGroups(right, true);
  if (!head || !tail) return null;
  const missing = 16 - head.length - tail.length;
  // "::" stands for at least one group; without it nothing may be missing.
  if (right === undefined ? missing !== 0 : missing < 2) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

/** A dotted IPv4 may only close the whole address. Zone ids fail here because "%" is not a hex digit. */
function parseGroups(text: string, closesAddress: boolean): number[] | null {
  if (text === '') return [];
  const groups = text.split(':');
  const bytes: number[] = [];
  for (const [i, group] of groups.entries()) {
    if (/^[0-9a-f]{1,4}$/i.test(group)) {
      const value = Number.parseInt(group, 16);
      bytes.push(value >> 8, value & 0xff);
      continue;
    }
    const ipv4 = closesAddress && i === groups.length - 1 ? parseIpv4(group) : null;
    if (!ipv4) return null;
    bytes.push(...ipv4);
  }
  return bytes;
}

// --- URLs

const MAX_URL_LENGTH = 2048;
const UNSAFE_CHARACTER = /[\s\\\p{Cc}]/u;
const RAW_PARTS = /^https:\/\/([^/?#]+)([^?#]*)/i;
const ENCODED_PATH_SYNTAX = /%(?:2f|5c|2e)/i;
const INTERNAL_NAME = /(?:^|\.)(?:localhost|local|internal|localdomain|home\.arpa)$/;

export interface OutboundUrlRules {
  /** Exact hostnames in punycode form. An empty list allows no host; omitted, any public host passes. */
  allowedHosts?: readonly string[] | undefined;
  /** Matched on segment boundaries. An empty list allows no path; omitted, any path passes. */
  allowedPathPrefixes?: readonly string[] | undefined;
}

/** Static checks only. A name that passes may still resolve to a private address. */
export function parseOutboundUrl(raw: string, { allowedHosts, allowedPathPrefixes }: OutboundUrlRules = {}): URL {
  // The parser silently drops or rewrites these characters, so they are refused rather than normalized.
  if (raw.length > MAX_URL_LENGTH || UNSAFE_CHARACTER.test(raw)) throw new OutboundUrlError('invalid_url');
  // Read from the raw text: the parser hides empty userinfo and fragments, and resolves %2e%2e.
  const [, authority = '', rawPath = ''] = RAW_PARTS.exec(raw) ?? [];
  if (authority === '' || authority.includes('@') || raw.includes('#') || !URL.canParse(raw)) {
    throw new OutboundUrlError('invalid_url');
  }

  const url = new URL(raw);
  if (url.port !== '' || hasNextParam(url.searchParams)) throw new OutboundUrlError('invalid_url');

  const literal = ipLiteral(url.hostname);
  if (literal !== null && !isPublicAddress(literal)) throw new OutboundUrlError('private_address');
  if (literal === null && !isPublicName(url.hostname)) throw new OutboundUrlError('host_not_allowed');
  if (allowedHosts && !allowedHosts.includes(url.hostname)) throw new OutboundUrlError('host_not_allowed');

  if (ENCODED_PATH_SYNTAX.test(rawPath)) throw new OutboundUrlError('path_not_allowed');
  if (allowedPathPrefixes && !allowedPathPrefixes.some((prefix) => hasPathPrefix(url.pathname, prefix))) {
    throw new OutboundUrlError('path_not_allowed');
  }
  return url;
}

/** An allowed host must not be able to bounce the request on to another target. */
export function hasNextParam(params: URLSearchParams): boolean {
  let found = false;
  params.forEach((_value, name) => {
    if (name.toLowerCase() === 'next') found = true;
  });
  return found;
}

/** The parser has already turned every numeric spelling (hex, octal, short forms) into dotted decimal. */
function ipLiteral(hostname: string): string | null {
  if (hostname.startsWith('[')) return hostname.slice(1, -1);
  return parseIpv4(hostname) ? hostname : null;
}

function isPublicName(hostname: string): boolean {
  return hostname.includes('.') && !hostname.endsWith('.') && !INTERNAL_NAME.test(hostname);
}

function hasPathPrefix(path: string, prefix: string): boolean {
  if (!prefix.startsWith('/')) return false; // an empty prefix must not match everything
  const base = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
  return path === base || path.startsWith(`${base}/`);
}

// --- Resolution

export interface SafeOutboundUrl {
  readonly url: URL;
  readonly addresses: readonly string[];
}

/**
 * Call immediately before connecting, and connect only to the returned addresses: a second lookup by the
 * HTTP client may give a different answer. Where the client resolves names itself, also pass it
 * createGuardedLookup.
 */
export async function assertSafeOutboundUrl(
  raw: string,
  { resolve, ...rules }: OutboundUrlRules & { resolve: HostResolver },
): Promise<SafeOutboundUrl> {
  const url = parseOutboundUrl(raw, rules);
  const literal = ipLiteral(url.hostname);
  return { url, addresses: literal === null ? await resolvePublic(resolve, url.hostname) : [literal] };
}

/** One private answer rejects the whole name: the client, not this check, would pick the address to use. */
async function resolvePublic(resolve: HostResolver, hostname: string): Promise<string[]> {
  let addresses: string[];
  try {
    addresses = [...(await resolve(hostname))];
  } catch {
    // The resolver's own error names the host, so it is not attached as a cause.
    throw new OutboundUrlError('unresolvable_host');
  }
  if (addresses.length === 0) throw new OutboundUrlError('unresolvable_host');
  if (!addresses.every((address) => isPublicAddress(address))) throw new OutboundUrlError('private_address');
  return addresses;
}

// Structural copies of Node's lookup types, because this package compiles without them.

export interface LookupOptions {
  all?: boolean | undefined;
  family?: number | 'IPv4' | 'IPv6' | undefined;
}

export interface LookupAddress {
  address: string;
  family: number;
}

export type LookupCallback = (error: Error | null, address: string | LookupAddress[], family?: number) => void;

export type GuardedLookup = (hostname: string, options: LookupOptions, callback: LookupCallback) => void;

/**
 * The `lookup` option of Node's https.request. It resolves again at connect time and hands over only the
 * addresses it has just checked, which closes DNS rebinding between the check and the connection.
 * Node skips `lookup` for IP literals, so the URL must still pass parseOutboundUrl first.
 */
export function createGuardedLookup(resolve: HostResolver): GuardedLookup {
  return (hostname, options, callback) => {
    lookupPublic(resolve, hostname, options.family).then(
      ([first, ...others]) => {
        if (options.all) callback(null, [first, ...others]);
        else callback(null, first.address, first.family);
      },
      (error: Error) => callback(error, options.all ? [] : ''),
    );
  };
}

async function lookupPublic(
  resolve: HostResolver,
  hostname: string,
  family: LookupOptions['family'],
): Promise<[LookupAddress, ...LookupAddress[]]> {
  const wanted = family === 'IPv4' ? 4 : family === 'IPv6' ? 6 : (family ?? 0);
  // Filtered after the check, so a private address of the other family still rejects the name.
  const [first, ...others] = (await resolvePublic(resolve, hostname))
    .map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
    .filter((entry) => wanted === 0 || entry.family === wanted);
  if (!first) throw new OutboundUrlError('unresolvable_host');
  return [first, ...others];
}
