const MESSAGES = {
  ledger_misconfigured: 'erasure ledger: the backend and the auth mode do not belong together, or a setting is missing',
  ledger_conflict: 'erasure ledger: another entry already uses this object key',
  ledger_corrupt_entry: 'erasure ledger: an entry does not match its object key or its schema',
  ledger_invalid_cursor: 'erasure ledger: the cursor is not valid',
  ledger_unknown_kid: 'erasure ledger: this key id is not in the keyring',
  identity_unavailable: 'managed identity: no usable token was returned',
  invalid_prefix: 'replay: the prefix does not lie inside the dead-letter folder',
  invalid_quarantine_key: 'replay: not a quarantine object key',
  unscrubbed_record: 'replay: the record still carries identity data',
  shard_too_large: 'replay: the shard exceeds the size limit',
  seal_empty: 'seal: there is nothing to seal',
  seal_invalid_input: 'seal: an input is malformed, duplicated or belongs to another program',
  seal_unsealable_provenance: 'seal: only first-party, edge, origin and client-supplied data can be sealed',
  tombstone_missing: 'erasure: no tombstone exists for this hash',
} as const;

export type GovernanceErrorCode = keyof typeof MESSAGES;

/** Messages are static, so logging one can never leak a key, a subject or a stored value. */
export class GovernanceError extends Error {
  readonly code: GovernanceErrorCode;

  constructor(code: GovernanceErrorCode) {
    super(MESSAGES[code]);
    this.name = 'GovernanceError';
    this.code = code;
  }
}

/** Provider-restricted data was about to leave the places where its retention limit is enforced (V3 §8 #4). */
export class ProvenanceTaintError extends Error {
  readonly code = 'linkedin_taint';

  constructor() {
    super('provenance firewall: provider-restricted data cannot be used here');
    this.name = 'ProvenanceTaintError';
  }
}
