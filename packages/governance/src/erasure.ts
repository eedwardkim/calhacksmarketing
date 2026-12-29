import type { HmacKeyring } from '@waggle/contracts/env';
import type { ErasureLedgerEntry } from '@waggle/contracts/ledger';
import type { TenantTx } from '@waggle/db';
import { sql } from 'kysely';
import { deterministicEntryId, hashSubjectUnderAllKeys } from './erasure-ledger';
import { GovernanceError } from './errors';

export interface ErasureCounts {
  subjects: number;
  events: number;
  touches: number;
  conversions: number;
  cohort_rows: number;
  dedupe_rows: number;
}

export interface ErasureResult {
  counts: ErasureCounts;
  /** Programs whose credits were computed from rows that are now gone. */
  programIds: string[];
}

export function noErasures(): ErasureCounts {
  return { subjects: 0, events: 0, touches: 0, conversions: 0, cohort_rows: 0, dedupe_rows: 0 };
}

export function addErasures(sum: ErasureCounts, more: ErasureCounts): ErasureCounts {
  return Object.fromEntries(Object.entries(sum).map(([key, value]) => [key, value + more[key as keyof ErasureCounts]])) as unknown as ErasureCounts;
}

/**
 * The ledger entries of one erasure. Ingest writes a tombstone for every key in the ring within one statement,
 * so the tombstones of a person share their time of erasure. Each one gets its own entry: after a restore,
 * rows that were written under an older key can still be found, and the number of objects matches the
 * number of tombstones.
 */
export async function ledgerEntriesOf(trx: TenantTx, orgId: string, ledgerHash: string): Promise<ErasureLedgerEntry[]> {
  const { rows } = await sql<{ ledger_hash: string; identity_namespace: string; erased_at: Date }>`
    select t.ledger_hash, t.identity_namespace, t.erased_at
    from erasure_tombstone t
    join erasure_tombstone own on own.org_id = t.org_id and own.erased_at = t.erased_at and own.identity_namespace = t.identity_namespace
    where own.org_id = ${orgId} and own.ledger_hash = ${ledgerHash}
    order by t.ledger_hash
  `.execute(trx);
  // No tombstone, no request for an erasure: nothing may be deleted on the word of a job alone.
  if (rows.length === 0) throw new GovernanceError('tombstone_missing');
  return rows.map((row) => {
    const entry = { org_id: orgId.toLowerCase(), subject_keyed_hash: row.ledger_hash, erased_at: row.erased_at.toISOString() };
    return { ...entry, entry_id: deterministicEntryId(entry), identity_namespace: row.identity_namespace, ledger_kid: kidOf(row.ledger_hash), reason: 'erased' };
  });
}

function kidOf(ledgerHash: string): number {
  return Number(/^el_v(\d+)_/.exec(ledgerHash)?.[1]);
}

/** Makes sure that no event can bring the subject back, also in a database that was restored to an earlier time. */
export async function ensureTombstone(trx: TenantTx, entry: ErasureLedgerEntry): Promise<void> {
  await trx
    .insertInto('erasure_tombstone')
    .values({
      org_id: entry.org_id, ledger_hash: entry.subject_keyed_hash, identity_namespace: entry.identity_namespace,
      erased_at: entry.erased_at, reason: entry.reason,
    })
    .onConflict((oc) => oc.doNothing())
    .execute();
}

/**
 * Removes everything that belongs to the subjects with these keyed hashes (V3 §5.4). Safe to repeat.
 *
 * `subjectId` names a subject whose row may already be gone while its events still point to it. It only
 * counts if no other subject uses it, so a wrong id cannot touch anybody else.
 */
export async function eraseByLedgerHash(trx: TenantTx, orgId: string, ledgerHashes: readonly string[], subjectId: string | null = null): Promise<ErasureResult> {
  const hashes = [...ledgerHashes];
  const matching = () =>
    trx.selectFrom('subject').select(['id', 'identity_namespace', 'external_subject_id']).where('org_id', '=', orgId).where('ledger_hash', 'in', hashes);
  // The lock that ingest takes before it touches a subject. Without it, an event that is being stored right
  // now could add a row behind the deletes below.
  const names = (await matching().execute()).map((row) => `subject:${orgId.toLowerCase()}:${row.identity_namespace}:${row.external_subject_id}`).sort();
  for (const name of names) await sql`select pg_advisory_xact_lock(hashtextextended(${name}, 0))`.execute(trx);
  const subjects = (await matching().forUpdate().execute()).map((row) => row.id);
  const orphan = subjectId !== null && !subjects.includes(subjectId) && !(await subjectExists(trx, orgId, subjectId)) ? [subjectId] : [];

  const result = await eraseSubjects(trx, orgId, [...subjects, ...orphan]);
  const cohorts = await trx.deleteFrom('series_cohort_membership').where('org_id', '=', orgId).where('ledger_hash', 'in', hashes).executeTakeFirst();
  // The rows stay, because they still recognize a repeated event. They only stop naming the person.
  const dedupe = await trx.updateTable('event_dedupe').set({ subject_id_hash: null }).where('org_id', '=', orgId).where('subject_id_hash', 'in', hashes).executeTakeFirst();
  return {
    ...result,
    counts: { ...result.counts, cohort_rows: Number(cohorts.numDeletedRows), dedupe_rows: Number(dedupe.numUpdatedRows) },
  };
}

async function subjectExists(trx: TenantTx, orgId: string, id: string): Promise<boolean> {
  return (await trx.selectFrom('subject').select('id').where('org_id', '=', orgId).where('id', '=', id).executeTakeFirst()) !== undefined;
}

/** Events first and the subject last: foreign keys point at it, and its id is what finds the events. */
export async function eraseSubjects(trx: TenantTx, orgId: string, subjectIds: readonly string[]): Promise<ErasureResult> {
  const counts = noErasures();
  if (subjectIds.length === 0) return { counts, programIds: [] };
  const ids = [...subjectIds];
  const events = await trx
    .updateTable('event')
    .set({ subject_id: null, payload_json: JSON.stringify({ erased: true }) })
    .where('org_id', '=', orgId)
    .where('subject_id', 'in', ids)
    .executeTakeFirst();
  const touches = await trx.deleteFrom('touch').where('org_id', '=', orgId).where('subject_id', 'in', ids).returning('program_id').execute();
  // Cascades to attribution_credit.
  const conversions = await trx.deleteFrom('conversion').where('org_id', '=', orgId).where('subject_id', 'in', ids).returning('program_id').execute();
  // Clears referrer_subject_id on everybody this person referred.
  const subjects = await trx.deleteFrom('subject').where('org_id', '=', orgId).where('id', 'in', ids).executeTakeFirst();
  return {
    counts: { ...counts, events: Number(events.numUpdatedRows), touches: touches.length, conversions: conversions.length, subjects: Number(subjects.numDeletedRows) },
    programIds: [...new Set([...touches, ...conversions].map((row) => row.program_id))].sort(),
  };
}

/**
 * Subjects without a stored hash, by the hash they would have. Ingest fills the column on the next event, so
 * a restored row can still lack it, and a search by ledger_hash would then miss an erased person.
 */
export async function adoptMissingHashes(trx: TenantTx, orgId: string, ring: HmacKeyring, erased: ReadonlySet<string>): Promise<number> {
  const rows = await trx
    .selectFrom('subject')
    .select(['id', 'identity_namespace', 'external_subject_id'])
    .where('org_id', '=', orgId)
    .where('ledger_hash', 'is', null)
    .execute();
  let adopted = 0;
  for (const row of rows) {
    const hash = hashSubjectUnderAllKeys(ring, orgId, row.identity_namespace, row.external_subject_id).find((candidate) => erased.has(candidate));
    if (hash === undefined) continue;
    await trx.updateTable('subject').set({ ledger_hash: hash }).where('org_id', '=', orgId).where('id', '=', row.id).execute();
    adopted += 1;
  }
  return adopted;
}
