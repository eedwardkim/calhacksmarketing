const MESSAGES = {
  invalid_aad: 'vault: the secret context is invalid',
  aad_mismatch: 'vault: the envelope does not belong to this secret context',
  invalid_envelope: 'vault: the envelope is malformed',
  invalid_public_key: 'vault: the wrap public key is not usable',
  private_key_unavailable: 'vault: this runtime holds no private wrap keys',
  invalid_keyring: 'vault: a private wrap key does not match its public key',
  target_key_unavailable: 'vault: the target wrap key is unknown or expired',
  decrypt_failed: 'vault: the envelope could not be opened',
} as const;

export type VaultErrorCode = keyof typeof MESSAGES;

/** Messages are static and no underlying error is attached, so logging one can never leak input. */
export class VaultError extends Error {
  readonly code: VaultErrorCode;

  constructor(code: VaultErrorCode) {
    super(MESSAGES[code]);
    this.name = 'VaultError';
    this.code = code;
  }
}
