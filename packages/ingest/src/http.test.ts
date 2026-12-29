import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { bearerToken, isFreshUnixTimestamp, parseJsonBody, PayloadTooLargeError, readBodyWithLimit, secretTextEquals, verifyBodySignature } from './http';

const bytes = (text: string) => new TextEncoder().encode(text);
const request = (init: RequestInit & { duplex?: 'half' }) => new Request('https://app.example.invalid/', { method: 'POST', ...init });

describe('readBodyWithLimit', () => {
  it('returns the exact bytes up to and including the limit', async () => {
    const chunks = [bytes('ab'), bytes('cde')];
    const stream = () => new ReadableStream<Uint8Array>({ start(c) { chunks.forEach((chunk) => c.enqueue(chunk)); c.close(); } });
    expect(new TextDecoder().decode(await readBodyWithLimit(request({ body: stream(), duplex: 'half' }), 5))).toBe('abcde');
    await expect(readBodyWithLimit(request({ body: stream(), duplex: 'half' }), 4)).rejects.toBeInstanceOf(PayloadTooLargeError);
    expect(await readBodyWithLimit(request({}), 5)).toHaveLength(0);
  });

  it('believes a Content-Length that is too large and checks one that is not', async () => {
    await expect(readBodyWithLimit(request({ body: 'x', headers: { 'content-length': '99' } }), 5)).rejects.toBeInstanceOf(PayloadTooLargeError);
    await expect(readBodyWithLimit(request({ body: 'xxxxxx', headers: { 'content-length': '1' } }), 5)).rejects.toBeInstanceOf(PayloadTooLargeError);
  });
});

describe('request signatures', () => {
  const secret = bytes('synthetic');
  const body = bytes('{"a":1}');
  const signature = `v1=${createHmac('sha256', secret).update('1700000000.{"a":1}').digest('hex')}`;

  it('covers the header values and the body', () => {
    expect(verifyBodySignature({ secret, signature, signedHeaders: ['1700000000'], body })).toBe(true);
    expect(verifyBodySignature({ secret, signature, signedHeaders: ['1700000001'], body })).toBe(false);
    expect(verifyBodySignature({ secret, signature, signedHeaders: ['1700000000', 'x'], body })).toBe(false);
    expect(verifyBodySignature({ secret, signature, signedHeaders: ['1700000000'], body: bytes('{"a":2}') })).toBe(false);
    expect(verifyBodySignature({ secret: bytes('other'), signature, signedHeaders: ['1700000000'], body })).toBe(false);
  });

  it('takes one spelling only', () => {
    for (const other of [null, '', signature.slice(3), signature.toUpperCase(), `${signature}00`, `v2${signature.slice(2)}`]) {
      expect(verifyBodySignature({ secret, signature: other, signedHeaders: ['1700000000'], body })).toBe(false);
    }
  });
});

describe('header parsing', () => {
  it('accepts timestamps within five minutes', () => {
    const now = new Date(1_700_000_000_000);
    expect(['1700000000', '1699999700', '1700000300'].every((value) => isFreshUnixTimestamp(value, now))).toBe(true);
    expect([null, '', '1699999699', '1700000301', '1700000000.0', ' 1700000000', '1e9', '-1'].some((value) => isFreshUnixTimestamp(value, now))).toBe(false);
  });

  it('reads bearer tokens and compares secrets', () => {
    expect(bearerToken(request({ headers: { authorization: 'bearer abc' } }))).toBe('abc');
    for (const authorization of ['abc', 'Basic abc', 'Bearer a b', 'Bearer ']) expect(bearerToken(request({ headers: { authorization } }))).toBeNull();
    expect(secretTextEquals('same', 'same')).toBe(true);
    expect(secretTextEquals('same', 'sam')).toBe(false);
  });

  it('parses strict UTF-8 JSON only', () => {
    expect(parseJsonBody(bytes('{"a":1}'))).toEqual({ a: 1 });
    expect(parseJsonBody(bytes('{'))).toBeUndefined();
    expect(parseJsonBody(new Uint8Array([0x22, 0xff, 0x22]))).toBeUndefined();
  });
});
