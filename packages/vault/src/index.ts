import { x25519 } from '@noble/curves/ed25519.js';
import {
  decodeKey32,
  type VaultPort,
  type VaultPrivateKeyring,
  type WebEnv,
  type WorkerEnv,
  type WrappedSecretEnvelope,
} from '@waggle/contracts';
import { canonicalAad, checkEnvelope, openEnvelope, sealEnvelope, type WrapKeyPair } from './envelope';
import { VaultError } from './errors';

export { canonicalAad } from './envelope';
export { VaultError, type VaultErrorCode } from './errors';

export interface VaultPortDeps {
  /**
   * The private keyring exists in the worker only (V3 §8 #1). Without it the port can encrypt, and
   * decryptSecret and rewrapSecret must reject.
   */
  env: Pick<WebEnv, 'VAULT_WRAP_PUBLIC_KEY_B64' | 'VAULT_WRAP_PUBLIC_KID'> & Partial<Pick<WorkerEnv, 'VAULT_WRAP_PRIVATE_KEYS_JSON'>>;
}

interface RingKey extends WrapKeyPair {
  /** Epoch milliseconds, null while the key has no end date. */
  decryptUntil: number | null;
}

type Ring = ReadonlyMap<number, RingKey>;

export function createVaultPort({ env }: VaultPortDeps): VaultPort {
  let decoded: Ring | undefined;

  function requireKeyring(): VaultPrivateKeyring {
    const keyring = env.VAULT_WRAP_PRIVATE_KEYS_JSON;
    if (!keyring) throw new VaultError('private_key_unavailable');
    return keyring;
  }

  /** Decoding is done once, but expiry is judged on every call: a worker can outlive a key's end date. */
  function liveKeys(keyring: VaultPrivateKeyring): Ring {
    decoded ??= decodeKeyring(keyring);
    const now = Date.now();
    return new Map([...decoded].filter(([, key]) => key.decryptUntil === null || key.decryptUntil > now));
  }

  return {
    async encryptSecret(aad, plaintext) {
      canonicalAad(aad); // an invalid context is reported as such, not as a mismatch
      // The label is sealed into the envelope, so a wrong one cannot be corrected without a rewrap.
      if (aad.wrapKeyVersion !== env.VAULT_WRAP_PUBLIC_KID) throw new VaultError('aad_mismatch');
      return sealEnvelope(aad, decodeKey32(env.VAULT_WRAP_PUBLIC_KEY_B64), plaintext);
    },

    async decryptSecret(aad, envelope) {
      const keyring = requireKeyring();
      const canonical = checkEnvelope(aad, envelope);
      return openWithRing(liveKeys(keyring), canonical, envelope);
    },

    async rewrapSecret(aad, envelope, targetWrapKid) {
      const keyring = requireKeyring();
      const canonical = checkEnvelope(aad, envelope);
      const keys = liveKeys(keyring);
      const target = keys.get(targetWrapKid);
      if (!target) throw new VaultError('target_key_unavailable');
      // The ciphertext is bound to wrap_key_version as well, so replacing only the wrapped DEK is not enough.
      const plaintext = openWithRing(keys, canonical, envelope);
      try {
        return sealEnvelope({ ...aad, wrapKeyVersion: targetWrapKid }, target.pub, plaintext);
      } finally {
        plaintext.fill(0);
      }
    },
  };
}

/**
 * The label picks the key to try first. The others are a fallback for envelopes written before web knew the
 * id of its key, or while its public key and key id were rotated apart. Trying them is safe: the expected AAD
 * is bound into the HKDF info and into both GCM layers, so no key can open an envelope that was sealed for
 * another context. The warning keeps such drift visible; it names key ids only.
 */
function openWithRing(keys: Ring, canonical: string, envelope: WrappedSecretEnvelope): Uint8Array {
  const label = envelope.wrap_key_version;
  const candidates = [...keys].sort(([a], [b]) => Number(b === label) - Number(a === label));
  for (const [kid, key] of candidates) {
    const plaintext = openEnvelope(canonical, envelope, key);
    if (!plaintext) continue;
    if (kid !== label) console.warn(`[vault] wrap key mismatch: envelope labelled ${label}, opened with ${kid}`);
    return plaintext;
  }
  throw new VaultError('decrypt_failed');
}

/** A wrong pub_b64 would only surface later, as rewrapped secrets nobody can open. */
function decodeKeyring(keyring: VaultPrivateKeyring): Ring {
  const ring = new Map<number, RingKey>();
  for (const [kid, entry] of Object.entries(keyring.keys)) {
    const priv = decodeKey32(entry.priv_b64);
    const pub = decodeKey32(entry.pub_b64);
    if (!Buffer.from(x25519.getPublicKey(priv)).equals(pub)) throw new VaultError('invalid_keyring');
    ring.set(Number(kid), { priv, pub, decryptUntil: entry.decrypt_until === null ? null : Date.parse(entry.decrypt_until) });
  }
  return ring;
}
