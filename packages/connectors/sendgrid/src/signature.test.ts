import { createPublicKey, generateKeyPairSync, type KeyObject, sign, verify } from 'node:crypto';
import { CLOCK_SKEW_MAX_S, SENDGRID_REPLAY_S } from '@waggle/contracts/constants';
import { describe, expect, it } from 'vitest';
import { isFreshTimestamp, verifySendgridSignature } from './index';

const timestamp = '1782864000';
const rawBody = Buffer.from('[{"event":"delivered","note":"\u00e9\u4e16"}]\r\n', 'utf8');
const signedBytes = Buffer.concat([Buffer.from(timestamp), rawBody]);

function pair(namedCurve = 'prime256v1') {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve });
  return { privateKey, publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
}
const signWith = (key: KeyObject, data: Uint8Array = signedBytes, dsaEncoding: 'der' | 'ieee-p1363' = 'der') =>
  sign('sha256', data, { key, dsaEncoding }).toString('base64');

const { privateKey, publicKeyPem } = pair();
const delivery = { publicKeyPem, signatureB64: signWith(privateKey), timestamp, rawBody };

describe('verifySendgridSignature', () => {
  it('accepts a P-256 signature over the timestamp followed by the raw bytes', () => {
    expect(verifySendgridSignature(delivery)).toBe(true);
  });

  it.each(['secp384r1', 'secp256k1', 'secp521r1'])('refuses a genuine %s signature', (curve) => {
    const other = pair(curve);
    const signatureB64 = signWith(other.privateKey);
    // Only the curve is wrong: Node itself is satisfied.
    expect(verify('sha256', signedBytes, createPublicKey(other.publicKeyPem), Buffer.from(signatureB64, 'base64'))).toBe(true);
    expect(verifySendgridSignature({ ...delivery, publicKeyPem: other.publicKeyPem, signatureB64 })).toBe(false);
  });

  it('refuses a private key in place of the public one', () => {
    const stored = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    expect(verifySendgridSignature({ ...delivery, publicKeyPem: stored })).toBe(false);
  });

  it('refuses another body, timestamp or key', () => {
    expect(verifySendgridSignature({ ...delivery, rawBody: Buffer.concat([rawBody, Buffer.from(' ')]) })).toBe(false);
    expect(verifySendgridSignature({ ...delivery, rawBody: new Uint8Array(0) })).toBe(false);
    expect(verifySendgridSignature({ ...delivery, timestamp: '1782864001' })).toBe(false);
    expect(verifySendgridSignature({ ...delivery, publicKeyPem: pair().publicKeyPem })).toBe(false);
  });

  it('refuses a signature over the body alone', () => {
    expect(verifySendgridSignature({ ...delivery, signatureB64: signWith(privateKey, rawBody) })).toBe(false);
  });

  it('refuses every encoding except strict base64 of DER', () => {
    const { signatureB64 } = delivery;
    const variants = [
      '', ' ', 'AAAA', 'not base64!', ` ${signatureB64}`, `${signatureB64}\n`, `${signatureB64}, ${signatureB64}`, `${signatureB64}====`,
      `-${signatureB64}`, signatureB64.repeat(50), Buffer.from(signatureB64, 'base64').toString('hex'), signWith(privateKey, signedBytes, 'ieee-p1363'),
    ];
    for (const variant of variants) expect(verifySendgridSignature({ ...delivery, signatureB64: variant })).toBe(false);
  });
});

describe('isFreshTimestamp', () => {
  const now = new Date('2026-07-01T00:00:00.000Z');
  const shifted = (seconds: number) => String(now.getTime() / 1000 + seconds);

  it('accepts the whole replay window and a small clock skew, edges included', () => {
    for (const seconds of [0, -SENDGRID_REPLAY_S, CLOCK_SKEW_MAX_S]) expect(isFreshTimestamp(shifted(seconds), now)).toBe(true);
  });

  it('refuses one second beyond either edge', () => {
    for (const seconds of [-SENDGRID_REPLAY_S - 1, CLOCK_SKEW_MAX_S + 1]) expect(isFreshTimestamp(shifted(seconds), now)).toBe(false);
  });

  it.each([[null], [''], [' '], ['abc'], ['-1'], ['1e9'], ['0x10'], [`${shifted(0)}.5`], [` ${shifted(0)}`], [`${shifted(0)}000`], [`${shifted(0)}, ${shifted(0)}`]])(
    'refuses %j', (value) => {
      expect(isFreshTimestamp(value, now)).toBe(false);
    },
  );
});
