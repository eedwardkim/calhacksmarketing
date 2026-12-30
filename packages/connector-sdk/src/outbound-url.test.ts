import { describe, expect, it } from 'vitest';
import {
  assertSafeOutboundUrl,
  createGuardedLookup,
  isPublicAddress,
  OutboundUrlError,
  parseOutboundUrl,
  type HostResolver,
  type LookupAddress,
  type LookupOptions,
  type OutboundUrlErrorCode,
  type OutboundUrlRules,
} from './index';

const PUBLIC_V4 = '8.8.8.8';
const PUBLIC_V6 = '2606:4700::1111';
const API = 'https://api.example.invalid';

const answers = (...addresses: string[]): HostResolver => () => Promise.resolve(addresses);

function codeOf(error: unknown): OutboundUrlErrorCode {
  expect(error).toBeInstanceOf(OutboundUrlError);
  return (error as OutboundUrlError).code;
}

function rejection(raw: string, rules?: OutboundUrlRules): OutboundUrlErrorCode | undefined {
  try {
    parseOutboundUrl(raw, rules);
  } catch (error) {
    return codeOf(error);
  }
  return undefined;
}

describe('isPublicAddress', () => {
  // First and last address of every blocked IPv4 range.
  it.each([
    ['0.0.0.0', '0.255.255.255'],
    ['10.0.0.0', '10.255.255.255'],
    ['100.64.0.0', '100.127.255.255'],
    ['127.0.0.0', '127.255.255.255'],
    ['169.254.0.0', '169.254.255.255'],
    ['172.16.0.0', '172.31.255.255'],
    ['192.0.0.0', '192.0.0.255'],
    ['192.0.2.0', '192.0.2.255'],
    ['192.88.99.0', '192.88.99.255'],
    ['192.168.0.0', '192.168.255.255'],
    ['198.18.0.0', '198.19.255.255'],
    ['198.51.100.0', '198.51.100.255'],
    ['203.0.113.0', '203.0.113.255'],
    ['224.0.0.0', '239.255.255.255'],
    ['240.0.0.0', '255.255.255.255'],
    ['127.0.0.1', '169.254.169.254'],
    ['168.63.129.16', '168.63.129.16'],
  ])('blocks %s to %s, also when mapped into IPv6', (first, last) => {
    for (const ip of [first, last]) {
      expect(isPublicAddress(ip)).toBe(false);
      expect(isPublicAddress(`::ffff:${ip}`)).toBe(false);
    }
  });

  // The direct neighbours of those ranges.
  it.each([
    PUBLIC_V4,
    '1.0.0.0',
    '9.255.255.255',
    '11.0.0.0',
    '100.63.255.255',
    '100.128.0.0',
    '126.255.255.255',
    '128.0.0.0',
    '168.63.129.15',
    '168.63.129.17',
    '169.253.255.255',
    '169.255.0.0',
    '172.15.255.255',
    '172.32.0.0',
    '191.255.255.255',
    '192.0.1.0',
    '192.0.1.255',
    '192.0.3.0',
    '192.88.98.255',
    '192.88.100.0',
    '192.167.255.255',
    '192.169.0.0',
    '198.17.255.255',
    '198.20.0.0',
    '198.51.99.255',
    '198.51.101.0',
    '203.0.112.255',
    '203.0.114.0',
    '223.255.255.255',
  ])('allows %s, also when mapped into IPv6', (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
    expect(isPublicAddress(`::ffff:${ip}`)).toBe(true);
  });

  it.each([
    '::',
    '::1',
    '::127.0.0.1',
    '::7f00:1',
    '::ffff:7f00:1',
    '::FFFF:A9FE:A9FE',
    '0:0:0:0:0:ffff:10.0.0.1',
    '::fffe:8.8.8.8',
    '64:ff9b::7f00:1',
    '64:ff9b::808:808',
    '100::1',
    '1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    '2001::',
    '2001:1ff:ffff:ffff:ffff:ffff:ffff:ffff',
    '2001:db8::',
    '2001:db8:ffff:ffff:ffff:ffff:ffff:ffff',
    '2002::',
    '2002:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    '3fff::',
    '3fff:fff:ffff:ffff:ffff:ffff:ffff:ffff',
    '4000::',
    'fc00::1',
    'fd00:ec2::254',
    'fe80::1',
    'ff02::1',
  ])('blocks %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it.each([
    PUBLIC_V6,
    '2000::',
    '2001:200::',
    '2001:db7:ffff:ffff:ffff:ffff:ffff:ffff',
    '2001:db9::',
    '2001:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    '2003::',
    '3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    '3fff:1000::',
    '2606:4700:0:0:0:0:8.8.8.8',
    '::ffff:808:808',
  ])('allows %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });

  it.each([
    '',
    '.',
    ':',
    'api.example.invalid',
    '8.8.8',
    '8.8.8.8.8',
    '8.8.8.',
    '08.8.8.8',
    '8.8.8.010',
    '256.8.8.8',
    '8.8.8.1000',
    '0x8.8.8.8',
    '134744072',
    '+8.8.8.8',
    ' 8.8.8.8',
    '8.8.8.8\n',
    '８.8.8.8',
    `[${PUBLIC_V6}]`,
    `${PUBLIC_V6}%eth0`,
    `${PUBLIC_V6}/128`,
    '2606:4700:::1111',
    '2606::4700::1111',
    '2606:4700:0:0:0:0:0',
    '2606:4700:0:0:0:0:0:0:1111',
    '2606:4700:0:0:0::0:0:1111',
    '2606:4700::1111:',
    ':2606:4700::1111',
    '2606:14700::1111',
    '2606:g700::1111',
    '2606:4700::8.8.8.8:1111',
    '2606:4700::08.8.8.8',
    '8.8.8.8::',
  ])('does not trust the unparseable %j', (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });
});

describe('parseOutboundUrl', () => {
  it.each([
    [`${API}/v3/stats?limit=10&nextpage=2`, 'api.example.invalid'],
    [`${API}:443/`, 'api.example.invalid'],
    ['HTTPS://API.Example.Invalid/', 'api.example.invalid'],
    ['https://bücher.example.invalid/', 'xn--bcher-kva.example.invalid'],
    ['https://mylocal.example.invalid/@handle', 'mylocal.example.invalid'],
    [`https://${PUBLIC_V4}/`, PUBLIC_V4],
    [`https://[${PUBLIC_V6}]/`, `[${PUBLIC_V6}]`],
  ])('accepts %s', (raw, hostname) => {
    expect(parseOutboundUrl(raw).hostname).toBe(hostname);
  });

  it('accepts at most 2048 characters', () => {
    const url = `${API}/`.padEnd(2048, 'a');
    expect(rejection(url)).toBeUndefined();
    expect(rejection(`${url}a`)).toBe('invalid_url');
  });

  it.each([
    '',
    'api.example.invalid',
    '//api.example.invalid/',
    'http://api.example.invalid/',
    'ftp://api.example.invalid/',
    'https:api.example.invalid/',
    'https:///api.example.invalid/',
    'https://',
    'https://1.2.3.4.5/',
    'https://[::1',
    'https://user@example.invalid/',
    'https://@api.example.invalid/',
    `https://user:${crypto.randomUUID()}@example.invalid/`,
    `${API}:8443/`,
    `${API}:80/`,
    `${API}/#top`,
    `${API}/#`,
    ` ${API}/`,
    `${API}/a b`,
    `${API}/a\tb`,
    `${API}/\n`,
    `${API}/\u0000`,
    `${API}/\u007f`,
    `${API}/\u0085`,
    `${API}/\u00a0`,
    `${API}\\@example.invalid/`,
    `${API}/?next=/home`,
    `${API}/?a=1&NEXT=%2Fhome`,
    `${API}/?%6eext=https%3A%2F%2Fother.example.invalid`,
    `${API}/?next`,
  ])('rejects %j as invalid', (raw) => {
    expect(rejection(raw)).toBe('invalid_url');
  });

  it.each([
    'https://0x7f.1/',
    'https://0177.0.0.1/',
    'https://2130706433/',
    'https://127.1/',
    'https://127.0.0.1./',
    'https://１２７.0.0.1/',
    'https://0/',
    'https://169.254.169.254/latest/meta-data/',
    'https://[::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://[fd00:ec2::254]/',
  ])('rejects the private address in %s', (raw) => {
    expect(rejection(raw)).toBe('private_address');
    expect(rejection(raw, { allowedHosts: ['127.0.0.1', '[::1]'] })).toBe('private_address');
  });

  it.each([
    'localhost',
    'LOCALHOST',
    'localhost.',
    'intranet',
    'api.example.invalid.',
    'api.localhost',
    'printer.local',
    'metadata.internal',
    'metadata.%69nternal',
    'metadata。internal',
    'metadata.internal.',
    'db.localdomain',
    'home.arpa',
    'router.home.arpa',
  ])('rejects the internal or incomplete name %s', (host) => {
    expect(rejection(`https://${host}/`)).toBe('host_not_allowed');
  });

  it('compares allowed hosts exactly, in punycode form', () => {
    const rules = { allowedHosts: ['api.example.invalid', 'xn--bcher-kva.example.invalid'] };
    expect(rejection(`${API}/`, rules)).toBeUndefined();
    expect(rejection('https://bücher.example.invalid/', rules)).toBeUndefined();
    for (const host of ['a.api.example.invalid', 'example.invalid', 'api.example.invalid.test', PUBLIC_V4]) {
      expect(rejection(`https://${host}/`, rules)).toBe('host_not_allowed');
    }
    expect(rejection(`${API}/`, { allowedHosts: [] })).toBe('host_not_allowed');
  });

  it('matches path prefixes on segment boundaries', () => {
    for (const prefix of ['/api', '/api/']) {
      const rules = { allowedPathPrefixes: ['/other', prefix] };
      for (const path of ['/api', '/api/', '/api/x', '/api?x=1', '/x/../api']) {
        expect(rejection(`${API}${path}`, rules)).toBeUndefined();
      }
      for (const path of ['', '/', '/apix', '/API', '/x/api', '/api/../admin', '//api']) {
        expect(rejection(`${API}${path}`, rules)).toBe('path_not_allowed');
      }
    }
    expect(rejection(`${API}/anything`, { allowedPathPrefixes: ['/'] })).toBeUndefined();
    expect(rejection(`${API}/anything`, { allowedPathPrefixes: [''] })).toBe('path_not_allowed');
    expect(rejection(`${API}/anything`, { allowedPathPrefixes: [] })).toBe('path_not_allowed');
  });

  it.each(['/api/%2e%2e/admin', '/api/.%2E/admin', '/api/%2E/x', '/api/..%2fadmin', '/api%2Fx', '/api/..%5Cadmin'])(
    'refuses the encoded path %s with or without a prefix rule',
    (path) => {
      expect(rejection(`${API}${path}`)).toBe('path_not_allowed');
      expect(rejection(`${API}${path}`, { allowedPathPrefixes: ['/'] })).toBe('path_not_allowed');
    },
  );

  it('allows encoded slashes in the query and keeps the URL out of the message', () => {
    expect(rejection(`${API}/x?path=%2Fa%2e`)).toBeUndefined();
    expect(() => parseOutboundUrl('https://metadata.internal/')).toThrow(/^outbound URL host is not allowed$/);
  });
});

describe('assertSafeOutboundUrl', () => {
  const check = (resolve: HostResolver, raw = `${API}/x`) =>
    assertSafeOutboundUrl(raw, { resolve }).then(
      ({ url, addresses }) => ({ href: url.href, addresses }),
      (error: unknown) => codeOf(error),
    );

  it('returns every address when all of them are public', async () => {
    const addresses = [PUBLIC_V4, PUBLIC_V6];
    expect(await check(answers(...addresses))).toEqual({ href: `${API}/x`, addresses });
  });

  it.each([[['10.0.0.5']], [[PUBLIC_V4, '10.0.0.5']], [['::1', PUBLIC_V6]], [[PUBLIC_V4, 'not-an-address']]])(
    'rejects the answers %j',
    async (addresses) => {
      expect(await check(answers(...addresses))).toBe('private_address');
    },
  );

  it('reports a name without answers and a failing resolver alike', async () => {
    expect(await check(answers())).toBe('unresolvable_host');
    expect(await check(() => Promise.reject(new Error('queryA ENOTFOUND')))).toBe('unresolvable_host');
    expect(
      await check(() => {
        throw new Error('resolver is closed');
      }),
    ).toBe('unresolvable_host');
  });

  it('does not resolve IP literals or URLs that fail the static checks', async () => {
    const asked: string[] = [];
    const resolve: HostResolver = (hostname) => {
      asked.push(hostname);
      return Promise.resolve([PUBLIC_V4]);
    };
    expect(await check(resolve, `https://${PUBLIC_V4}/`)).toMatchObject({ addresses: [PUBLIC_V4] });
    expect(await check(resolve, `https://[${PUBLIC_V6}]/`)).toMatchObject({ addresses: [PUBLIC_V6] });
    expect(await check(resolve, 'https://127.1/')).toBe('private_address');
    expect(await check(resolve, 'https://metadata.internal/')).toBe('host_not_allowed');
    expect(asked).toEqual([]);
    await check(resolve, 'https://API.example.invalid/');
    expect(asked).toEqual(['api.example.invalid']);
  });

  it('applies the static rules too', async () => {
    const rules = { resolve: answers(PUBLIC_V4), allowedHosts: ['other.example.invalid'] };
    await expect(assertSafeOutboundUrl(`${API}/`, rules)).rejects.toMatchObject({ code: 'host_not_allowed' });
  });
});

describe('createGuardedLookup', () => {
  type Answer = { address: string | LookupAddress[]; family?: number | undefined };

  function lookup(resolve: HostResolver, options: LookupOptions): Promise<Answer> {
    return new Promise((done, fail) => {
      createGuardedLookup(resolve)('api.example.invalid', options, (error, address, family) => {
        if (error) fail(error);
        else done({ address, family });
      });
    });
  }

  const both = answers(PUBLIC_V6, PUBLIC_V4);
  const v4 = { address: PUBLIC_V4, family: 4 };
  const v6 = { address: PUBLIC_V6, family: 6 };

  it('returns one address, honouring the requested family', async () => {
    expect(await lookup(both, {})).toEqual(v6);
    expect(await lookup(both, { all: false, family: 0 })).toEqual(v6);
    for (const family of [4, 'IPv4'] as const) expect(await lookup(both, { family })).toEqual(v4);
    for (const family of [6, 'IPv6'] as const) expect(await lookup(both, { family })).toEqual(v6);
  });

  it('returns a list for all: true', async () => {
    expect(await lookup(both, { all: true })).toEqual({ address: [v6, v4], family: undefined });
    expect(await lookup(both, { all: true, family: 4 })).toEqual({ address: [v4], family: undefined });
  });

  it('catches a name that is rebound between the check and the connection', async () => {
    const queue = [[PUBLIC_V4], ['127.0.0.1']];
    const resolve: HostResolver = () => Promise.resolve(queue.shift() ?? []);
    expect(await assertSafeOutboundUrl(`${API}/`, { resolve })).toMatchObject({ addresses: [PUBLIC_V4] });
    const error: unknown = await lookup(resolve, { all: true }).catch((reason: unknown) => reason);
    expect(codeOf(error)).toBe('private_address');
  });

  it('rejects a private address even when it belongs to the other family', async () => {
    const mixed = answers(PUBLIC_V4, '::1');
    for (const options of [{}, { all: true }, { family: 4 }]) {
      await expect(lookup(mixed, options)).rejects.toMatchObject({ code: 'private_address' });
    }
  });

  it('fails when no address of the requested family exists', async () => {
    await expect(lookup(answers(PUBLIC_V4), { family: 6 })).rejects.toMatchObject({ code: 'unresolvable_host' });
    await expect(lookup(answers(), { all: true })).rejects.toMatchObject({ code: 'unresolvable_host' });
  });
});
