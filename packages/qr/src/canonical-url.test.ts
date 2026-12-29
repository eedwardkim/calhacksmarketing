import { QR_MAX_HOST_LEN, QR_MAX_URL_LEN } from '@waggle/contracts/constants';
import { describe, expect, it } from 'vitest';
import { canonicalQrUrl } from './index';

const REF7 = '7K3QXMT';
const hostOfLength = (length: number) => 'example.invalid'.padStart(length, 'a.');

describe('canonicalQrUrl', () => {
  it('prints the host and the code in uppercase', () => {
    const url = canonicalQrUrl('go.example-org.invalid', '7k3qxmt');
    expect(url).toBe('HTTPS://GO.EXAMPLE-ORG.INVALID/7K3QXMT');
    expect(url).toHaveLength(38);
  });

  it('allows a host of 51 characters, which makes a URL of 67', () => {
    expect(hostOfLength(QR_MAX_HOST_LEN)).toHaveLength(51);
    expect(canonicalQrUrl(hostOfLength(QR_MAX_HOST_LEN), REF7)).toHaveLength(QR_MAX_URL_LEN);
  });

  it.each([
    ['a host of 52 characters', hostOfLength(QR_MAX_HOST_LEN + 1), REF7],
    ['a signed ref that does not fit', 'go.example.invalid', `${REF7}.${'0'.repeat(36)}`],
  ])('is too long: %s', (_, hostname, ref7) => {
    expect(() => canonicalQrUrl(hostname, ref7)).toThrow(expect.objectContaining({ name: 'QrInputError', code: 'too_long' }));
  });

  it.each([
    ['no host', '', REF7],
    ['a single label', 'localhost', REF7],
    ['an empty label', 'go..example.invalid', REF7],
    ['a trailing dot', 'example.invalid.', REF7],
    ['a label that ends in a hyphen', 'go-.example.invalid', REF7],
    ['a port', 'example.invalid:443', REF7],
    ['a path', 'example.invalid/go', REF7],
    ['credentials', 'user@example.invalid', REF7],
    ['an underscore', 'go_to.example.invalid', REF7],
    ['a letter that uppercases to ASCII', 'stra\u00dfe.example.invalid', REF7],
    ['a dotless i, which uppercases to I', 'b\u0131.example.invalid', REF7],
    ['no code', 'example.invalid', ''],
    ['an alias', 'example.invalid', 'org/flyer'],
    ['an alias of seven characters', 'example.invalid', 'flyer-1'],
    ['a wrong check character', 'example.invalid', '7K3QXMV'],
    ['a letter outside the alphabet', 'example.invalid', '7K3QXMI'],
    ['a signed ref that would fit', 'a.invalid', `${REF7}.${'0'.repeat(36)}`],
    ['a query string', 'example.invalid', `${REF7}?a=1`],
    ['a trailing line break', 'example.invalid', `${REF7}\n`],
  ])('is not canonical: %s', (_, hostname, ref7) => {
    expect(() => canonicalQrUrl(hostname, ref7)).toThrow(expect.objectContaining({ name: 'QrInputError', code: 'not_canonical' }));
  });

  it('does not repeat the input in the error', () => {
    expect(() => canonicalQrUrl('secret-host', REF7)).toThrow(/^a QR code can only hold a canonical short link$/);
  });
});
