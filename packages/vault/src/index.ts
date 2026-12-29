import { createUnimplementedPort, type VaultPort, type WebEnv, type WorkerEnv } from '@waggle/contracts';

export interface VaultPortDeps {
  /**
   * The private keyring exists in the worker only (V3 §8 #1). Without it the port can encrypt, and
   * decryptSecret and rewrapSecret must reject.
   */
  env: Pick<WebEnv, 'VAULT_WRAP_PUBLIC_KEY_B64'> & Partial<Pick<WorkerEnv, 'VAULT_WRAP_PRIVATE_KEYS_JSON'>>;
}

export function createVaultPort(_deps: VaultPortDeps): VaultPort {
  return createUnimplementedPort<VaultPort>('VaultPort', 'L1');
}
