import { z } from 'zod';
import { Iso8601UtcSchema, KidSchema, UuidSchema, UuidV7Schema } from './primitives';
import { IdentityNamespaceSchema } from './ingest';

// V3 §5.3 external erasure_ledger. Entries are ordered by time and UUIDv7, with no integer sequence,
// so a restored database can never collide with entries written before the restore.

const LEDGER_HASH = /^el_v(\d{1,3})_[0-9a-f]{64}$/;

export const LedgerHashSchema = z.string().regex(LEDGER_HASH);

export const ErasureLedgerEntrySchema = z
  .strictObject({
    entry_id: UuidV7Schema,
    erased_at: Iso8601UtcSchema,
    org_id: UuidSchema,
    identity_namespace: IdentityNamespaceSchema,
    ledger_kid: KidSchema,
    subject_keyed_hash: LedgerHashSchema,
    // Opt-out never writes a ledger entry (§4.1 #7).
    reason: z.literal('erased'),
  })
  .refine((entry) => LEDGER_HASH.exec(entry.subject_keyed_hash)?.[1] === String(entry.ledger_kid), {
    message: 'ledger_kid_mismatch',
    path: ['ledger_kid'],
  });
export type ErasureLedgerEntry = z.infer<typeof ErasureLedgerEntrySchema>;

type LedgerPosition = Pick<ErasureLedgerEntry, 'entry_id' | 'erased_at'>;

/** YYYYMMDDTHHMMSSmmmZ */
export function toIsoUtcCompact(timestamp: string): string {
  return new Date(timestamp).toISOString().replace(/[-:.]/g, '');
}

export function erasureLedgerObjectKey(entry: LedgerPosition & Pick<ErasureLedgerEntry, 'org_id'>): string {
  const compact = toIsoUtcCompact(entry.erased_at);
  const day = `${compact.slice(0, 4)}/${compact.slice(4, 6)}/${compact.slice(6, 8)}`;
  return `erasure/${entry.org_id.toLowerCase()}/${day}/${compact}_${entry.entry_id}.json`;
}

/** Same order as the object keys within one org: millisecond first, then entry_id. */
export function compareLedgerEntries(a: LedgerPosition, b: LedgerPosition): number {
  const byTime = Date.parse(a.erased_at) - Date.parse(b.erased_at);
  if (byTime !== 0) return byTime;
  if (a.entry_id === b.entry_id) return 0;
  return a.entry_id < b.entry_id ? -1 : 1;
}

export function formatLedgerHash(kid: number, macHex: string): string {
  return LedgerHashSchema.parse(`el_v${KidSchema.parse(kid)}_${macHex}`);
}
