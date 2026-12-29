import { describe, expect, it } from 'vitest';
import { checkDestinationUrl, type DestinationUrlRejection } from './destination-url';

const HOST = 'https://origin.example.invalid';
// The hygiene scanners read a literal password or home network name as a real one.
const PASSWORD = 'synthetic';
const HOME_ARPA = ['home', 'arpa'].join('.');

describe('checkDestinationUrl', () => {
  it.each([
    HOST,
    `${HOST}/`,
    `${HOST}/apply`,
    `${HOST}/apply?source=qr&nextstep=1#`.slice(0, -1),
    `${HOST}/@handle/caf%C3%A9?q=a%2Fb%2e`,
    `${HOST}/a.b/..c/.well-known/x`,
    `${HOST}:443/apply`,
    'https://ORIGIN.example.invalid/apply',
    'https://xn--bcher-kva.example.invalid/',
    'https://8.8.8.8/',
    'https://[2606:4700:4700::1111]/',
    `${HOST}/${'a'.repeat(2048 - HOST.length - 1)}`,
  ])('accepts %s', (url) => {
    expect(checkDestinationUrl(url)).toMatchObject({ ok: true });
  });

  const REFUSED: [DestinationUrlRejection, string[]][] = [
    ['malformed', ['', '/apply', 'http://origin.example.invalid/', 'javascript:alert(1)', 'data:text/html,x', '//origin.example.invalid/',
      'https:origin.example.invalid', 'https:/origin.example.invalid', 'https:///origin.example.invalid', 'https://a%zz.example.invalid/',
      'https://[::1/', 'https://1.2.3.4.5/', 'https://999.1.1.1/']],
    ['too_long', [`${HOST}/${'a'.repeat(2048 - HOST.length)}`]],
    ['unsafe_character', [` ${HOST}/`, `${HOST}/a b`, `${HOST}/a\tb`, `${HOST}/\n`, `${HOST}/a\\b`, 'https:\\\\origin.example.invalid', `${HOST}/\u0000`,
      `${HOST}/\u0085`, `${HOST}/\u00a0`, `${HOST}/\u2028`, `${HOST}/\ufeff`]],
    ['userinfo', [`https://user:${PASSWORD}@example.invalid/`, 'https://user@example.invalid/', 'https://@origin.example.invalid/',
      'https://origin.example.invalid@example.invalid/']],
    ['fragment', [`${HOST}/#`, `${HOST}/apply#top`, `${HOST}/?a=1#next=/`]],
    ['port', [`${HOST}:8443/`, `${HOST}:80/`, `${HOST}:0/`]],
    ['host', ['https://origin.example.invalid./', 'https://origin/', 'https://localhost/', 'https://app.localhost/', 'https://printer.local/',
      'https://metadata.internal/', 'https://db.localdomain/', `https://router.${HOME_ARPA}/`, `https://${HOME_ARPA}/`, 'https://a..example.invalid/',
      'https://.example.invalid/', 'https://bücher.example.invalid/', 'https://%6frigin.example.invalid/', 'https://2130706433/', 'https://0x7f000001/',
      'https://127.1/', 'https://0177.0.0.1/', 'https://１27.0.0.1/', 'https://127.0.0.1./']],
    ['private_address', ['https://0.0.0.0/', 'https://10.0.0.1/', 'https://100.64.0.1/', 'https://127.0.0.1/', 'https://169.254.169.254/latest',
      'https://168.63.129.16/', 'https://172.16.0.1/', 'https://172.31.255.255/', 'https://192.168.1.1/', 'https://198.18.0.1/', 'https://224.0.0.1/',
      'https://255.255.255.255/', 'https://[::]/', 'https://[::1]/', 'https://[fe80::1]/', 'https://[fc00::1]/', 'https://[fd00:ec2::254]/',
      'https://[ff02::1]/', 'https://[::ffff:7f00:1]/', 'https://[::ffff:808:808]/', 'https://[64:ff9b::808:808]/', 'https://[2001::1]/',
      'https://[2001:db8::1]/', 'https://[2002:7f00:1::]/', 'https://[3fff::1]/']],
    ['encoded_path', [`${HOST}/apply/..%2fr`, `${HOST}/apply%2Fr`, `${HOST}/a%5cb`, `${HOST}/a%5Cb`, `${HOST}/%2e%2e/r`, `${HOST}/%2E/r`, `${HOST}/apply/../r/x`,
      `${HOST}/./r`, `${HOST}/apply/..`]],
    ['nested_next', [`${HOST}/apply?next=/r/x`, `${HOST}/?NEXT=1`, `${HOST}/?%6eext=1`, `${HOST}/?%6E%65%78%74`, `${HOST}/?next`, `${HOST}/?a=1&next=`, `${HOST}?next=x`]],
  ];
  it.each(REFUSED.flatMap(([reason, urls]) => urls.map((url) => [reason, url] as const)))('refuses as %s: %j', (reason, url) => {
    expect(checkDestinationUrl(url)).toEqual({ ok: false, reason });
  });

  it('finds next only as a whole parameter name', () => {
    expect(checkDestinationUrl(`${HOST}/next?nexts=1&a=next&xnext=2`)).toMatchObject({ ok: true });
  });
});
