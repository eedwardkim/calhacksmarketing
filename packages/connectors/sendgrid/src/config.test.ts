import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isP256PublicKeyPem, SENDGRID_CONNECTOR_TYPE, sendgridDeliveryWebhook, SendgridWebhookConfigSchema } from './index';

const ec = (namedCurve: string) => generateKeyPairSync('ec', { namedCurve });
const spki = (key: { export(options: { type: 'spki'; format: 'pem' }): string | Buffer }) => key.export({ type: 'spki', format: 'pem' }).toString();
const p256 = ec('prime256v1');
const pem = spki(p256.publicKey);

const REJECTED: [name: string, value: unknown][] = [
  ['a P-384 key', spki(ec('secp384r1').publicKey)],
  ['a secp256k1 key', spki(ec('secp256k1').publicKey)],
  ['an RSA key', spki(generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey)],
  ['an Ed25519 key', spki(generateKeyPairSync('ed25519').publicKey)],
  ['a PKCS#8 private key', p256.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()],
  ['a SEC1 private key', p256.privateKey.export({ type: 'sec1', format: 'pem' }).toString()],
  ['a private key behind the public one', pem + p256.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()],
  ['two public keys', pem + pem],
  ['text before the block', `key: ${pem}`],
  ['text after the block', `${pem}trailing`],
  ['a certificate label', pem.replaceAll('PUBLIC KEY', 'CERTIFICATE')],
  ['a truncated block', pem.replace(/\n.{20}/, '\n')],
  ['the bare base64 body', pem.split('\n').slice(1, -2).join('')],
  ['nonsense', 'nonsense'],
  ['an empty string', ''],
];

describe('isP256PublicKeyPem', () => {
  it.each([
    ['as exported', pem],
    ['with surrounding whitespace', `\n  ${pem}\n\n`],
    ['with CRLF line ends', pem.replaceAll('\n', '\r\n')],
  ])('accepts a P-256 key %s', (_name, value) => {
    expect(isP256PublicKeyPem(value)).toBe(true);
  });

  it.each(REJECTED)('rejects %s', (_name, value) => {
    expect(isP256PublicKeyPem(value)).toBe(false);
  });

  it.each([[undefined], [null], [42], [{ key: pem }], [[pem]], [Buffer.from(pem)]])('rejects a value that is not text', (value) => {
    expect(isP256PublicKeyPem(value)).toBe(false);
  });
});

describe('webhook settings', () => {
  const schemas = [
    ['the delivery schema', SendgridWebhookConfigSchema],
    ['the settings schema', sendgridDeliveryWebhook.configSchema],
  ] as const;
  const valid = { sendgrid_public_key_pem: pem, allowed_categories: ['spring', 'x'.repeat(255)] };

  describe.each(schemas)('%s', (_name, schema) => {
    it('accepts both keys and leaves unrelated ones alone', () => {
      expect(schema.parse({ ...valid, note: 'kept' })).toEqual({ ...valid, note: 'kept' });
      expect(schema.safeParse({ ...valid, allowed_categories: [] }).success).toBe(true);
    });

    it.each([...REJECTED, ['an oversized value', `${pem}${' '.repeat(2000)}`], ['null', null]])('rejects %s as the public key', (_case, value) => {
      expect(schema.safeParse({ ...valid, sendgrid_public_key_pem: value }).success).toBe(false);
    });

    it.each([
      ['an empty category', ['']],
      ['a category over 255 characters', ['x'.repeat(256)]],
      ['a category that is not text', [1]],
      ['more than 100 categories', Array.from({ length: 101 }, (_, i) => `c${i}`)],
      ['a single string', 'spring'],
      ['null', null],
    ])('rejects %s', (_case, value) => {
      expect(schema.safeParse({ ...valid, allowed_categories: value }).success).toBe(false);
    });
  });

  it('may be saved before the keys are known, but cannot be used until both are', () => {
    for (const partial of [{}, { sendgrid_public_key_pem: pem }, { allowed_categories: ['spring'] }]) {
      expect(sendgridDeliveryWebhook.configSchema.safeParse(partial).success).toBe(true);
      expect(SendgridWebhookConfigSchema.safeParse(partial).success).toBe(false);
    }
  });

  it('describes a connection that always names its program', () => {
    expect(Object.isFrozen(sendgridDeliveryWebhook)).toBe(true);
    expect(sendgridDeliveryWebhook).toMatchObject({ connectorType: SENDGRID_CONNECTOR_TYPE, requiresProgramBinding: true });
  });
});
