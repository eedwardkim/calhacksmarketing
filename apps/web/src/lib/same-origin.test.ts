import { describe, expect, it } from 'vitest';
import { assertSameOrigin } from './same-origin';

const APP = 'https://app.example.invalid/ignored/path';
const check = (headers: Record<string, string>) => () => assertSameOrigin(new Request('https://app.example.invalid/api/x', { method: 'POST', headers }), APP);

describe('assertSameOrigin', () => {
  it.each<[Record<string, string>]>([
    [{}],
    [{ 'sec-fetch-site': 'same-origin' }],
    [{ 'sec-fetch-site': 'none' }],
    [{ origin: 'https://app.example.invalid' }],
    [{ 'sec-fetch-site': 'same-origin', origin: 'https://app.example.invalid' }],
  ])('accepts %o', (headers) => expect(check(headers)).not.toThrow());

  it.each<[Record<string, string>]>([
    [{ 'sec-fetch-site': 'cross-site' }],
    [{ 'sec-fetch-site': 'same-site' }],
    [{ origin: 'https://evil.example.invalid' }],
    [{ origin: 'null' }],
    [{ origin: 'http://app.example.invalid' }],
    [{ origin: 'https://app.example.invalid:8443' }],
    // One good header does not excuse the other.
    [{ 'sec-fetch-site': 'same-origin', origin: 'https://evil.example.invalid' }],
    [{ 'sec-fetch-site': 'cross-site', origin: 'https://app.example.invalid' }],
  ])('refuses %o', (headers) => {
    expect(check(headers)).toThrow(expect.objectContaining({ status: 403, code: 'cross_site_request' }));
  });
});
