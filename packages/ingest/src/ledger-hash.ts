import { createHmac } from 'node:crypto';
import type { HmacKeyring } from '@waggle/contracts/env';
import { formatLedgerHash } from '@waggle/contracts/ledger';
import { decodeKey32 } from '@waggle/contracts/primitives';

export interface LedgerHashes {
  /** Written to new rows. */
  active: string;
  /** Under every key still in the ring, so a tombstone written before a rotation keeps matching. */
  all: string[];
}

/**
 * subject_keyed_hash of V3 §5.4. ErasureLedgerPort.hashSubjectId() computes the same value; this copy needs
 * no ledger storage, so ingest never waits for or depends on that service.
 */
export function ledgerHashes(ring: HmacKeyring, orgId: string, identityNamespace: string, externalSubjectId: string): LedgerHashes {
  const message = `waggle.erasure.v1\0${orgId.toLowerCase()}\0${identityNamespace}\0${externalSubjectId}`;
  const byKid = new Map<number, string>();
  for (const [kid, entry] of Object.entries(ring.keys)) {
    const mac = createHmac('sha256', decodeKey32(entry.key_b64)).update(message, 'utf8').digest('hex');
    byKid.set(Number(kid), formatLedgerHash(Number(kid), mac));
  }
  const active = byKid.get(ring.active_kid);
  if (active === undefined) throw new Error('the erasure ledger keyring has no active key');
  return { active, all: [...byKid.values()] };
}
