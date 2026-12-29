import { LedgerHashSchema } from '@waggle/contracts/ledger';
import { UuidSchema } from '@waggle/contracts/primitives';
import { withTenantTx } from '@waggle/db';
import { eraseByLedgerHash, ledgerEntriesOf } from '@waggle/governance';
import { z } from 'zod';
import { addAttributionRerun } from '../jobs';
import type { WorkerTask } from './index';

/** Enqueued by ingest for `subject.deleted` with reason `erased`. An opt-out never comes here (V3 §4.1 #7). */
const PayloadSchema = z.object({ org_id: UuidSchema, ledger_hash: LedgerHashSchema, subject_id: UuidSchema.nullish() });

/**
 * Second half of a hard erasure (V3 §5.4); ingest has already written the tombstones. The ledger comes
 * first: if the database is restored to a moment between the two steps, the erasure is still on record.
 * Every step can be repeated.
 */
export const processErasure: WorkerTask = async ({ db, erasureLedger, quarantine }, payload) => {
  const { org_id: orgId, ledger_hash: ledgerHash, subject_id: subjectId } = PayloadSchema.parse(payload);
  const entries = await withTenantTx(db, orgId, (trx) => ledgerEntriesOf(trx, orgId, ledgerHash));
  for (const entry of entries) await erasureLedger.appendEntry(entry);

  const hashes = entries.map((entry) => entry.subject_keyed_hash);
  await withTenantTx(db, orgId, async (trx) => {
    const { programIds } = await eraseByLedgerHash(trx, orgId, hashes, subjectId ?? null);
    await addAttributionRerun(trx, orgId, programIds);
  });
  await quarantine.eraseSubject(hashes);
};
