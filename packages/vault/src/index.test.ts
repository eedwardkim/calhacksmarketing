import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type JsonWebKey,
} from 'node:crypto';
import { VaultPrivateKeyringSchema, type VaultAad, type WrappedSecretEnvelope } from '@waggle/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VaultError, canonicalAad, createVaultPort, type VaultErrorCode } from './index';

const AAD: VaultAad = {
  orgId: '01940000-0000-7000-8000-0000000000aa',
  connectionId: '01940000-0000-7000-8000-0000000000bb',
  secretName: 'primary_token',
  provider: 'example_provider',
  keyVersion: 3,
  wrapKeyVersion: 1,
};
const CANONICAL =
  '01940000-0000-7000-8000-0000000000aa|01940000-0000-7000-8000-0000000000bb|primary_token|example_provider|3|1';

const PAST = '2026-02-01T00:00:00Z';
const BYTE_FIELDS = ['ephemeral_pub_key', 'wrap_nonce', 'wrapped_dek', 'ciphertext_nonce', 'ciphertext'] as const;

interface TestKey {
  priv_b64: string;
  pub_b64: string;
  valid_from: string;
  decrypt_until: string | null;
}

/** Key pairs come from node:crypto, so the package's own curve code never vouches for itself. */
function makeKey(decryptUntil: string | null = null): TestKey {
  const jwk = generateKeyPairSync('x25519').privateKey.export({ format: 'jwk' });
  return { priv_b64: jwk.d!, pub_b64: jwk.x!, valid_from: '2026-01-01T00:00:00Z', decrypt_until: decryptUntil };
}

const webPort = (key: TestKey, kid = AAD.wrapKeyVersion) =>
  createVaultPort({ env: { VAULT_WRAP_PUBLIC_KEY_B64: key.pub_b64, VAULT_WRAP_PUBLIC_KID: kid } });

function workerPort(keys: Record<string, TestKey>) {
  const kid = Number(Object.keys(keys).at(-1));
  const ring = VaultPrivateKeyringSchema.parse({ active_kid: kid, keys });
  return createVaultPort({
    env: { VAULT_WRAP_PUBLIC_KEY_B64: keys[kid]!.pub_b64, VAULT_WRAP_PUBLIC_KID: kid, VAULT_WRAP_PRIVATE_KEYS_JSON: ring },
  });
}

async function rejection(promise: Promise<unknown>): Promise<VaultError> {
  const error: unknown = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof VaultError)) throw new Error('expected a VaultError rejection');
  return error;
}

async function expectCode(promise: Promise<unknown>, code: VaultErrorCode) {
  expect((await rejection(promise)).code).toBe(code);
}

function flipped(bytes: Uint8Array, index: number, mask = 0x01): Uint8Array {
  const copy = new Uint8Array(bytes);
  copy[index]! ^= mask;
  return copy;
}

const secret = () => new Uint8Array(randomBytes(40));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('canonicalAad', () => {
  it('joins the six parts with "|" and lowercases both ids', () => {
    expect(canonicalAad(AAD)).toBe(CANONICAL);
    const upper = { ...AAD, orgId: AAD.orgId.toUpperCase(), connectionId: AAD.connectionId.toUpperCase() };
    expect(canonicalAad(upper)).toBe(CANONICAL);
  });

  it('accepts the edges of the wrap key id range', () => {
    expect(canonicalAad({ ...AAD, wrapKeyVersion: 0 })).toMatch(/\|0$/);
    expect(canonicalAad({ ...AAD, wrapKeyVersion: 255 })).toMatch(/\|255$/);
  });

  it.each<[string, Partial<VaultAad>]>([
    ['a non-UUID org', { orgId: 'org' }],
    ['a padded UUID', { orgId: ` ${AAD.orgId}` }],
    ['a non-UUID connection', { connectionId: '' }],
    ['"|" in the secret name', { secretName: 'primary|token' }],
    ['"|" in the provider', { provider: 'example|provider' }],
    ['an empty secret name', { secretName: '' }],
    ['an empty provider', { provider: '' }],
    ['a control character in the secret name', { secretName: 'primary\ntoken' }],
    ['a control character in the provider', { provider: 'example\u0000' }],
    ['key version 0', { keyVersion: 0 }],
    ['a fractional key version', { keyVersion: 1.5 }],
    ['an unsafe key version', { keyVersion: Number.MAX_SAFE_INTEGER + 1 }],
    ['a NaN key version', { keyVersion: Number.NaN }],
    ['a negative wrap version', { wrapKeyVersion: -1 }],
    ['wrap version 256', { wrapKeyVersion: 256 }],
    ['a fractional wrap version', { wrapKeyVersion: 0.5 }],
  ])('rejects %s', async (_label, change) => {
    const key = makeKey();
    const aad = { ...AAD, ...change };
    expect(() => canonicalAad(aad)).toThrow(VaultError);
    await expectCode(webPort(key).encryptSecret(aad, secret()), 'invalid_aad');
    const envelope = await webPort(key).encryptSecret(AAD, secret());
    await expectCode(workerPort({ '1': key }).decryptSecret(aad, envelope), 'invalid_aad');
  });
});

describe('encryptSecret and decryptSecret', () => {
  it.each([0, 1, 40, 1024 * 1024])('round-trips %i bytes', async (size) => {
    const key = makeKey();
    const plaintext = new Uint8Array(randomBytes(size));
    const envelope = await webPort(key).encryptSecret(AAD, plaintext);
    const opened = await workerPort({ '1': key }).decryptSecret(AAD, envelope);
    expect(Buffer.from(opened).equals(plaintext)).toBe(true);
    // A pooled Buffer would expose neighbouring memory through .buffer.
    expect(opened.buffer.byteLength).toBe(size);
  });

  it('produces the frozen field sizes and labels', async () => {
    const envelope = await webPort(makeKey()).encryptSecret(AAD, secret());
    expect(BYTE_FIELDS.map((field) => envelope[field].length)).toEqual([32, 12, 48, 12, 40 + 16]);
    expect(envelope).toMatchObject({ key_version: 3, wrap_key_version: 1, aad_canonical: CANONICAL });
  });

  it('uses a fresh DEK, ephemeral key and nonces every time', async () => {
    const port = webPort(makeKey());
    const plaintext = secret();
    const [a, b] = await Promise.all([port.encryptSecret(AAD, plaintext), port.encryptSecret(AAD, plaintext)]);
    for (const field of BYTE_FIELDS) expect(Buffer.from(a[field]).equals(b[field])).toBe(false);
    expect(Buffer.from(a.wrap_nonce).equals(a.ciphertext_nonce)).toBe(false);
  });

  it('treats ids case-insensitively', async () => {
    const key = makeKey();
    const plaintext = secret();
    const upper = { ...AAD, orgId: AAD.orgId.toUpperCase(), connectionId: AAD.connectionId.toUpperCase() };
    const envelope = await webPort(key).encryptSecret(upper, plaintext);
    expect(envelope.aad_canonical).toBe(CANONICAL);
    expect(await workerPort({ '1': key }).decryptSecret(AAD, envelope)).toEqual(plaintext);
  });

  it('leaves caller buffers untouched and can be used repeatedly', async () => {
    const key = makeKey();
    const port = workerPort({ '1': key });
    const plaintext = secret();
    const plaintextBefore = new Uint8Array(plaintext);
    const envelope = await port.encryptSecret(AAD, plaintext);
    const envelopeBefore = structuredClone(envelope);
    expect(await port.decryptSecret(AAD, envelope)).toEqual(plaintext);
    await port.rewrapSecret(AAD, envelope, 1);
    expect(await port.decryptSecret(AAD, envelope)).toEqual(plaintext);
    expect(plaintext).toEqual(plaintextBefore);
    expect(envelope).toEqual(envelopeBefore);
  });

  it('opens envelopes whose fields are Buffers, as the database driver returns them', async () => {
    const key = makeKey();
    const plaintext = secret();
    const envelope = await webPort(key).encryptSecret(AAD, plaintext);
    const row = { ...envelope };
    for (const field of BYTE_FIELDS) row[field] = Buffer.from(envelope[field]);
    expect(await workerPort({ '1': key }).decryptSecret(AAD, row)).toEqual(plaintext);
  });

  it('refuses a low-order recipient key', async () => {
    const port = webPort({ ...makeKey(), pub_b64: Buffer.alloc(32).toString('base64') });
    await expectCode(port.encryptSecret(AAD, secret()), 'invalid_public_key');
  });

  it('refuses a label other than the id of its own key, in web and in the worker', async () => {
    const keys = { '1': makeKey(), '2': makeKey() };
    for (const port of [webPort(keys['2'], 2), workerPort(keys)]) {
      for (const wrapKeyVersion of [0, 1, 3]) {
        await expectCode(port.encryptSecret({ ...AAD, wrapKeyVersion }, secret()), 'aad_mismatch');
      }
      expect((await port.encryptSecret({ ...AAD, wrapKeyVersion: 2 }, secret())).wrap_key_version).toBe(2);
    }
  });

  it('accepts key id 0', async () => {
    const key = makeKey();
    const aad = { ...AAD, wrapKeyVersion: 0 };
    const plaintext = secret();
    const envelope = await webPort(key, 0).encryptSecret(aad, plaintext);
    expect(await workerPort({ '0': key }).decryptSecret(aad, envelope)).toEqual(plaintext);
  });
});

/** The scheme of V3 §8 #1 written a second time on node:crypto alone. */
describe('wire format', () => {
  const jwkPrivate = (key: TestKey) => ({ kty: 'OKP', crv: 'X25519', d: key.priv_b64, x: key.pub_b64 }) as JsonWebKey;
  const jwkPublic = (raw: Uint8Array) =>
    ({ kty: 'OKP', crv: 'X25519', x: Buffer.from(raw).toString('base64url') }) as JsonWebKey;
  const rawPublic = (key: TestKey) => Buffer.from(key.pub_b64, 'base64url');

  function referenceKek(own: TestKey, peer: Uint8Array, ephemeral: Uint8Array, recipient: Uint8Array): Buffer {
    const shared = diffieHellman({
      privateKey: createPrivateKey({ key: jwkPrivate(own), format: 'jwk' }),
      publicKey: createPublicKey({ key: jwkPublic(peer), format: 'jwk' }),
    });
    const salt = Buffer.concat([ephemeral, recipient]);
    return Buffer.from(hkdfSync('sha256', shared, salt, `waggle.vault.wrap.v1|${CANONICAL}`, 32));
  }

  function referenceOpen(key: Uint8Array, nonce: Uint8Array, sealed: Uint8Array): Buffer {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
    decipher.setAAD(Buffer.from(CANONICAL, 'utf8'));
    decipher.setAuthTag(sealed.slice(-16));
    return Buffer.concat([decipher.update(sealed.slice(0, -16)), decipher.final()]);
  }

  function referenceSeal(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array): Uint8Array {
    const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(CANONICAL, 'utf8'));
    return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  }

  it('is readable by an independent implementation', async () => {
    const recipient = makeKey();
    const plaintext = secret();
    const envelope = await webPort(recipient).encryptSecret(AAD, plaintext);
    const ephemeral = envelope.ephemeral_pub_key;
    const kek = referenceKek(recipient, ephemeral, ephemeral, rawPublic(recipient));
    const dek = referenceOpen(kek, envelope.wrap_nonce, envelope.wrapped_dek);
    expect(dek.length).toBe(32);
    expect(referenceOpen(dek, envelope.ciphertext_nonce, envelope.ciphertext).equals(plaintext)).toBe(true);
  });

  it('opens what an independent implementation wrote', async () => {
    const recipient = makeKey();
    const ephemeral = makeKey();
    const plaintext = secret();
    const [dek, wrapNonce, ciphertextNonce] = [randomBytes(32), randomBytes(12), randomBytes(12)];
    const kek = referenceKek(ephemeral, rawPublic(recipient), rawPublic(ephemeral), rawPublic(recipient));
    const envelope: WrappedSecretEnvelope = {
      key_version: 3,
      wrap_key_version: 1,
      ephemeral_pub_key: rawPublic(ephemeral),
      wrap_nonce: wrapNonce,
      wrapped_dek: referenceSeal(kek, wrapNonce, dek),
      ciphertext_nonce: ciphertextNonce,
      ciphertext: referenceSeal(dek, ciphertextNonce, plaintext),
      aad_canonical: CANONICAL,
    };
    expect(await workerPort({ '1': recipient }).decryptSecret(AAD, envelope)).toEqual(plaintext);
  });
});

describe('context binding and tampering', () => {
  const FOREIGN: [string, Partial<VaultAad>][] = [
    ['org', { orgId: '01940000-0000-7000-8000-0000000000cc' }],
    ['connection', { connectionId: '01940000-0000-7000-8000-0000000000cc' }],
    ['secret name', { secretName: 'other_token' }],
    ['provider', { provider: 'other_provider' }],
    ['key version', { keyVersion: 4 }],
    ['wrap version', { wrapKeyVersion: 2 }],
  ];

  it.each(FOREIGN)('refuses another %s, even when the envelope labels are forged to match', async (_label, change) => {
    const keys = { '1': makeKey(), '2': makeKey() };
    const envelope = await webPort(keys['1']).encryptSecret(AAD, secret());
    const foreign = { ...AAD, ...change };
    await expectCode(workerPort(keys).decryptSecret(foreign, envelope), 'aad_mismatch');
    await expectCode(workerPort(keys).rewrapSecret(foreign, envelope, 2), 'aad_mismatch');

    const forged = {
      ...envelope,
      key_version: foreign.keyVersion,
      wrap_key_version: foreign.wrapKeyVersion,
      aad_canonical: canonicalAad(foreign),
    };
    await expectCode(workerPort(keys).decryptSecret(foreign, forged), 'decrypt_failed');
    await expectCode(workerPort(keys).rewrapSecret(foreign, forged, 2), 'decrypt_failed');
  });

  it('refuses version columns that disagree with the AAD', async () => {
    const key = makeKey();
    const port = workerPort({ '1': key });
    const envelope = await port.encryptSecret(AAD, secret());
    await expectCode(port.decryptSecret(AAD, { ...envelope, key_version: 4 }), 'aad_mismatch');
    await expectCode(port.decryptSecret(AAD, { ...envelope, wrap_key_version: 2 }), 'aad_mismatch');
  });

  it.each(BYTE_FIELDS)('refuses a flipped bit anywhere in %s', async (field) => {
    const port = workerPort({ '1': makeKey() });
    const envelope = await port.encryptSecret(AAD, secret());
    const last = envelope[field].length - 1;
    for (let i = 0; i <= last; i++) {
      await expectCode(port.decryptSecret(AAD, { ...envelope, [field]: flipped(envelope[field], i) }), 'decrypt_failed');
    }
    // X25519 ignores the top bit of a public key, so only the HKDF salt catches this one.
    const topBit = { ...envelope, [field]: flipped(envelope[field], last, 0x80) };
    await expectCode(port.decryptSecret(AAD, topBit), 'decrypt_failed');
  });

  it.each(BYTE_FIELDS)('refuses a truncated %s', async (field) => {
    const port = workerPort({ '1': makeKey() });
    const envelope = await port.encryptSecret(AAD, new Uint8Array());
    const short = { ...envelope, [field]: envelope[field].slice(1) };
    await expectCode(port.decryptSecret(AAD, short), 'invalid_envelope');
  });

  it('refuses a low-order ephemeral key', async () => {
    const port = workerPort({ '1': makeKey() });
    const envelope = await port.encryptSecret(AAD, secret());
    await expectCode(port.decryptSecret(AAD, { ...envelope, ephemeral_pub_key: new Uint8Array(32) }), 'decrypt_failed');
  });

  it('refuses an envelope sealed for a key outside the ring', async () => {
    const envelope = await webPort(makeKey()).encryptSecret(AAD, secret());
    await expectCode(workerPort({ '1': makeKey() }).decryptSecret(AAD, envelope), 'decrypt_failed');
  });
});

describe('without the private keyring', () => {
  it('encrypts, but refuses to decrypt or rewrap before looking at the arguments', async () => {
    const port = webPort(makeKey());
    const envelope = await port.encryptSecret(AAD, secret());
    const invalid = { ...AAD, orgId: 'org' };
    await expectCode(port.decryptSecret(AAD, envelope), 'private_key_unavailable');
    await expectCode(port.rewrapSecret(AAD, envelope, 1), 'private_key_unavailable');
    await expectCode(port.decryptSecret(invalid, envelope), 'private_key_unavailable');
    await expectCode(port.rewrapSecret(invalid, envelope, 999), 'private_key_unavailable');
  });
});

describe('key selection', () => {
  it.each([1, 7])('opens an envelope labelled %i that was sealed for key 2, and warns with key ids only', async (label) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const keys = { '1': makeKey(), '2': makeKey() };
    const plaintext = secret();
    const aad = { ...AAD, wrapKeyVersion: label };
    const envelope = await webPort(keys['2'], label).encryptSecret(aad, plaintext);
    expect(await workerPort(keys).decryptSecret(aad, envelope)).toEqual(plaintext);
    await workerPort(keys).rewrapSecret(aad, envelope, 2);
    // The whole output, so nothing else about the secret, its context or a key can be in it.
    const line = `[vault] wrap key mismatch: envelope labelled ${label}, opened with 2`;
    expect(warn.mock.calls).toEqual([[line], [line]]);
  });

  it('does not warn when the labelled key opens the envelope, or when none does', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const keys = { '1': makeKey(), '2': makeKey() };
    const envelope = await webPort(keys['1']).encryptSecret(AAD, secret());
    await workerPort(keys).decryptSecret(AAD, envelope);
    await expectCode(workerPort({ '1': makeKey(), '2': makeKey() }).decryptSecret(AAD, envelope), 'decrypt_failed');
    expect(warn).not.toHaveBeenCalled();
  });

  it('never uses an expired key, whether labelled or as a fallback', async () => {
    const keys = { '1': makeKey(PAST), '2': makeKey() };
    const envelope = await webPort(keys['1']).encryptSecret(AAD, secret());
    await expectCode(workerPort(keys).decryptSecret(AAD, envelope), 'decrypt_failed');
    const aad = { ...AAD, wrapKeyVersion: 2 };
    const mislabelled = await webPort(keys['1'], 2).encryptSecret(aad, secret());
    await expectCode(workerPort(keys).decryptSecret(aad, mislabelled), 'decrypt_failed');
  });

  it('notices a key that expires while the process is running', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(PAST) - 1 });
    const key = makeKey(PAST);
    const port = workerPort({ '1': key });
    const plaintext = secret();
    const envelope = await port.encryptSecret(AAD, plaintext);
    expect(await port.decryptSecret(AAD, envelope)).toEqual(plaintext);
    vi.setSystemTime(Date.parse(PAST));
    await expectCode(port.decryptSecret(AAD, envelope), 'decrypt_failed');
  });

  it('refuses a ring in which any public key does not belong to its private key', async () => {
    const good = makeKey();
    const port = workerPort({ '1': good, '2': { ...makeKey(), pub_b64: makeKey().pub_b64 } });
    const envelope = await webPort(good).encryptSecret(AAD, secret());
    await expectCode(port.decryptSecret(AAD, envelope), 'invalid_keyring');
    await expectCode(port.rewrapSecret(AAD, envelope, 1), 'invalid_keyring');
    await expect(port.encryptSecret({ ...AAD, wrapKeyVersion: 2 }, secret())).resolves.toBeDefined();
  });
});

describe('rewrapSecret', () => {
  it('moves a secret from key 1 to key 2 with all-new key material', async () => {
    const keys = { '1': makeKey(), '2': makeKey() };
    const plaintext = secret();
    const before = await webPort(keys['1']).encryptSecret(AAD, plaintext);
    const after = await workerPort(keys).rewrapSecret(AAD, before, 2);
    const aad = { ...AAD, wrapKeyVersion: 2 };
    expect(after).toMatchObject({ key_version: 3, wrap_key_version: 2, aad_canonical: canonicalAad(aad) });
    for (const field of BYTE_FIELDS) expect(Buffer.from(after[field]).equals(before[field])).toBe(false);
    expect(await workerPort({ '2': keys['2'] }).decryptSecret(aad, after)).toEqual(plaintext);
    await expectCode(workerPort({ '1': keys['1'] }).decryptSecret(aad, after), 'decrypt_failed');
  });

  it('rewraps under the same key id', async () => {
    const port = workerPort({ '1': makeKey() });
    const plaintext = secret();
    const before = await port.encryptSecret(AAD, plaintext);
    const after = await port.rewrapSecret(AAD, before, 1);
    expect(Buffer.from(after.wrapped_dek).equals(before.wrapped_dek)).toBe(false);
    expect(await port.decryptSecret(AAD, after)).toEqual(plaintext);
  });

  it('refuses an unknown or expired target', async () => {
    const keys = { '1': makeKey(), '2': makeKey(PAST) };
    const port = workerPort(keys);
    const envelope = await webPort(keys['1']).encryptSecret(AAD, secret());
    for (const target of [2, 3, -1, 1.5, Number.NaN]) {
      await expectCode(port.rewrapSecret(AAD, envelope, target), 'target_key_unavailable');
    }
  });
});

describe('VaultError', () => {
  it('carries neither plaintext nor key material nor an underlying error', async () => {
    const key = makeKey();
    const other = makeKey();
    const word = randomBytes(16).toString('hex');
    const plaintext = new TextEncoder().encode(word);
    const envelope = await webPort(key).encryptSecret(AAD, plaintext);
    const broken = workerPort({ '1': { ...key, pub_b64: other.pub_b64 } });
    const errors = await Promise.all([
      rejection(webPort(key).decryptSecret(AAD, envelope)),
      rejection(webPort(key).encryptSecret({ ...AAD, secretName: `${word}|` }, plaintext)),
      rejection(workerPort({ '1': key }).decryptSecret({ ...AAD, secretName: word }, envelope)),
      rejection(workerPort({ '1': key }).decryptSecret(AAD, { ...envelope, wrap_nonce: plaintext })),
      rejection(workerPort({ '1': key }).rewrapSecret(AAD, envelope, 9)),
      rejection(workerPort({ '1': other }).decryptSecret(AAD, envelope)),
      rejection(broken.decryptSecret(AAD, envelope)),
    ]);
    expect(new Set(errors.map((error) => error.code)).size).toBe(errors.length);
    for (const error of errors) {
      const shown = `${String(error)} ${error.stack} ${JSON.stringify(error)}`;
      for (const value of [word, key.priv_b64, key.pub_b64, other.priv_b64, other.pub_b64, AAD.orgId]) {
        expect(shown.includes(value)).toBe(false);
      }
      expect(error.cause).toBeUndefined();
    }
  });
});
