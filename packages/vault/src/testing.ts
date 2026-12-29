import { generateKeyPairSync } from 'node:crypto';
import type { VaultPort } from '@waggle/contracts';
import { createVaultPort } from './index';

/** Tests only: one throwaway wrap key, as each of the two runtimes holds it (V3 §8 #1). */
export interface SyntheticVaults {
  /** Public key and key id, so it can only encrypt. */
  web: VaultPort;
  /** The private keyring as well. */
  worker: VaultPort;
}

export function createSyntheticVaults(kid: number): SyntheticVaults {
  const jwk = generateKeyPairSync('x25519').privateKey.export({ format: 'jwk' }) as { x: string; d: string };
  const web = { VAULT_WRAP_PUBLIC_KEY_B64: jwk.x, VAULT_WRAP_PUBLIC_KID: kid };
  const entry = { priv_b64: jwk.d, pub_b64: jwk.x, valid_from: '2026-01-01T00:00:00Z', decrypt_until: null };
  return {
    web: createVaultPort({ env: web }),
    worker: createVaultPort({ env: { ...web, VAULT_WRAP_PRIVATE_KEYS_JSON: { active_kid: kid, keys: { [String(kid)]: entry } } } }),
  };
}
