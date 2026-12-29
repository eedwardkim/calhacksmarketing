import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hasControlChar, type VaultAad, type WrappedSecretEnvelope } from '@waggle/contracts';
import { VaultError } from './errors';

// The frozen scheme of V3 §8 #1. Any change here makes stored secrets unreadable.

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const INFO_PREFIX = 'waggle.vault.wrap.v1|';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const encoder = new TextEncoder();

export interface WrapKeyPair {
  priv: Uint8Array;
  pub: Uint8Array;
}

/** The string both AES-GCM layers and the HKDF info are bound to. The database rebuilds the same text in a CHECK. */
export function canonicalAad(aad: VaultAad): string {
  const { orgId, connectionId, secretName, provider, keyVersion, wrapKeyVersion } = aad;
  const valid =
    UUID.test(orgId) &&
    UUID.test(connectionId) &&
    isLabel(secretName) &&
    isLabel(provider) &&
    Number.isSafeInteger(keyVersion) &&
    keyVersion >= 1 &&
    Number.isInteger(wrapKeyVersion) &&
    wrapKeyVersion >= 0 &&
    wrapKeyVersion <= 255;
  if (!valid) throw new VaultError('invalid_aad');
  return [orgId.toLowerCase(), connectionId.toLowerCase(), secretName, provider, keyVersion, wrapKeyVersion].join('|');
}

/** Checks everything that needs no key, and returns the canonical AAD the caller expects. */
export function checkEnvelope(aad: VaultAad, envelope: WrappedSecretEnvelope): string {
  const canonical = canonicalAad(aad);
  const wellFormed =
    envelope.ephemeral_pub_key.length === KEY_BYTES &&
    envelope.wrap_nonce.length === NONCE_BYTES &&
    envelope.wrapped_dek.length === KEY_BYTES + TAG_BYTES &&
    envelope.ciphertext_nonce.length === NONCE_BYTES &&
    envelope.ciphertext.length >= TAG_BYTES;
  if (!wellFormed) throw new VaultError('invalid_envelope');
  const matches =
    envelope.aad_canonical === canonical &&
    envelope.key_version === aad.keyVersion &&
    envelope.wrap_key_version === aad.wrapKeyVersion;
  if (!matches) throw new VaultError('aad_mismatch');
  return canonical;
}

export function sealEnvelope(aad: VaultAad, recipientPub: Uint8Array, plaintext: Uint8Array): WrappedSecretEnvelope {
  const canonical = canonicalAad(aad);
  const aadBytes = encoder.encode(canonical);
  const ephemeralPriv = randomBytes(KEY_BYTES);
  const dek = randomBytes(KEY_BYTES);
  let kek: Uint8Array | null = null;
  try {
    const ephemeralPub = x25519.getPublicKey(ephemeralPriv);
    kek = deriveKek(ephemeralPriv, recipientPub, ephemeralPub, recipientPub, canonical);
    if (!kek) throw new VaultError('invalid_public_key');
    const wrapNonce = new Uint8Array(randomBytes(NONCE_BYTES));
    const ciphertextNonce = new Uint8Array(randomBytes(NONCE_BYTES));
    return {
      key_version: aad.keyVersion,
      wrap_key_version: aad.wrapKeyVersion,
      ephemeral_pub_key: ephemeralPub,
      wrap_nonce: wrapNonce,
      wrapped_dek: gcmSeal(kek, wrapNonce, aadBytes, dek),
      ciphertext_nonce: ciphertextNonce,
      ciphertext: gcmSeal(dek, ciphertextNonce, aadBytes, plaintext),
      aad_canonical: canonical,
    };
  } finally {
    ephemeralPriv.fill(0);
    dek.fill(0);
    kek?.fill(0);
  }
}

/** Returns null when this key does not open the envelope, so the caller can try the next one. */
export function openEnvelope(canonical: string, envelope: WrappedSecretEnvelope, key: WrapKeyPair): Uint8Array | null {
  const aadBytes = encoder.encode(canonical);
  const ephemeralPub = envelope.ephemeral_pub_key;
  const kek = deriveKek(key.priv, ephemeralPub, ephemeralPub, key.pub, canonical);
  if (!kek) return null;
  let dek: Uint8Array | null = null;
  try {
    dek = gcmOpen(kek, envelope.wrap_nonce, aadBytes, envelope.wrapped_dek);
    return dek && gcmOpen(dek, envelope.ciphertext_nonce, aadBytes, envelope.ciphertext);
  } finally {
    kek.fill(0);
    dek?.fill(0);
  }
}

function isLabel(value: string): boolean {
  return value !== '' && !value.includes('|') && !hasControlChar(value);
}

function deriveKek(
  ownPriv: Uint8Array,
  peerPub: Uint8Array,
  ephemeralPub: Uint8Array,
  recipientPub: Uint8Array,
  canonical: string,
): Uint8Array | null {
  let shared: Uint8Array;
  try {
    shared = x25519.getSharedSecret(ownPriv, peerPub);
  } catch {
    // Low-order public keys give an all-zero shared secret, which anyone could compute.
    return null;
  }
  const salt = new Uint8Array(2 * KEY_BYTES);
  salt.set(ephemeralPub, 0);
  salt.set(recipientPub, KEY_BYTES);
  try {
    return hkdf(sha256, shared, salt, encoder.encode(INFO_PREFIX + canonical), KEY_BYTES);
  } finally {
    shared.fill(0);
  }
}

/** ciphertext || tag. */
function gcmSeal(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Uint8Array {
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const sealed = new Uint8Array(plaintext.length + TAG_BYTES);
  sealed.set(cipher.update(plaintext), 0); // GCM is a stream mode: final() never returns more bytes.
  cipher.final();
  sealed.set(cipher.getAuthTag(), plaintext.length);
  return sealed;
}

function gcmOpen(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Uint8Array | null {
  const tagStart = sealed.length - TAG_BYTES;
  const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  decipher.setAAD(aad);
  decipher.setAuthTag(sealed.subarray(tagStart));
  const unverified = decipher.update(sealed.subarray(0, tagStart));
  try {
    decipher.final();
    return new Uint8Array(unverified);
  } catch {
    return null;
  } finally {
    unverified.fill(0);
  }
}
