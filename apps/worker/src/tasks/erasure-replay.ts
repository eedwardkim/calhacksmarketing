import { compareLedgerEntries, type ErasureLedgerEntry } from '@waggle/contracts/ledger';
import { type TenantTx, withTenantTx } from '@waggle/db';
import { addErasures, adoptMissingHashes, ensureTombstone, eraseByLedgerHash, type ErasureCounts, noErasures } from '@waggle/governance';
import { z } from 'zod';
import type { WorkerDeps } from '../container';
import { addAttributionRerun, addJob } from '../jobs';
import { warn } from '../report';
import type { WorkerTask } from './index';

const PAGE = 500;
const BEGINNING = '1970-01-01T00:00:00.000Z';

export interface ErasureReplaySummary {
  status: 'complete' | 'incomplete';
  since: string;
  /** Organizations named in the ledger, suspended ones included. */
  orgs: number;
  /** Organizations that the restored database does not know, so it holds nothing of theirs either. */
  missing_orgs: number;
  entries: number;
  replayed: number;
  deleted: ErasureCounts;
  /** Where to continue after an incomplete replay. */
  next_since: string | null;
}

/**
 * Repeats every erasure in the external ledger against a database that was restored to an earlier time
 * (V3 §5.4). Traffic may only be let in again after a summary with status `complete`.
 *
 * Entries are applied oldest first across all organizations, so an interrupted replay can go on at a date.
 */
export async function replayErasures(
  { db, env, erasureLedger }: Pick<WorkerDeps, 'db' | 'env' | 'erasureLedger'>, { since = BEGINNING, signal }: { since?: string; signal?: AbortSignal } = {},
): Promise<ErasureReplaySummary> {
  const entries = await readLedger(erasureLedger, since);
  const hashesByOrg = new Map<string, Set<string>>();
  for (const entry of entries) hashesByOrg.set(entry.org_id, (hashesByOrg.get(entry.org_id) ?? new Set()).add(entry.subject_keyed_hash));

  const known = new Map<string, boolean>();
  let deleted = noErasures();
  let replayed = 0;
  let next: ErasureLedgerEntry | undefined;
  for (const entry of entries) {
    if (signal?.aborted) {
      next = entry;
      break;
    }
    const orgId = entry.org_id;
    const isFirstOfOrg = !known.has(orgId);
    const counts = await withTenantTx(db, orgId, async (trx) => {
      if (isFirstOfOrg) {
        known.set(orgId, await organizationExists(trx, orgId));
        if (known.get(orgId)) await adoptMissingHashes(trx, orgId, env.ERASURE_LEDGER_KEYS_JSON, hashesByOrg.get(orgId) ?? new Set());
      }
      if (!known.get(orgId)) return null;
      // The tombstone first: from then on no replayed event can create the subject again.
      await ensureTombstone(trx, entry);
      const result = await eraseByLedgerHash(trx, orgId, [entry.subject_keyed_hash]);
      await addAttributionRerun(trx, orgId, result.programIds);
      return result.counts;
    });
    if (!counts) continue;
    replayed += 1;
    deleted = addErasures(deleted, counts);
  }
  return {
    status: next ? 'incomplete' : 'complete',
    since,
    orgs: hashesByOrg.size,
    missing_orgs: [...known.values()].filter((exists) => !exists).length,
    entries: entries.length,
    replayed,
    deleted,
    next_since: next?.erased_at ?? null,
  };
}

/** Oldest first. An entry that was written twice, or once per retry, is applied once. */
async function readLedger(ledger: WorkerDeps['erasureLedger'], sinceIso: string): Promise<ErasureLedgerEntry[]> {
  const entries = new Map<string, ErasureLedgerEntry>();
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof ledger.listEntries>> = await ledger.listEntries({ sinceIso, cursor, limit: PAGE });
    for (const entry of page.entries) {
      const key = `${entry.org_id}:${entry.subject_keyed_hash}`;
      const existing = entries.get(key);
      if (!existing || compareLedgerEntries(entry, existing) < 0) entries.set(key, entry);
    }
    cursor = page.nextCursor;
  } while (cursor !== null);
  return [...entries.values()].sort(compareLedgerEntries);
}

/** Read under the organization's own row policy, which shows a suspended one as well. */
async function organizationExists(trx: TenantTx, orgId: string): Promise<boolean> {
  return (await trx.selectFrom('organization').select('id').where('id', '=', orgId).executeTakeFirst()) !== undefined;
}

const PayloadSchema = z.object({ since: z.iso.datetime().optional() });

/** For replays from inside the system. Operators use the command, which reports and has an exit code. */
export const replayErasuresJob: WorkerTask = async (deps, payload, signal) => {
  const { since } = PayloadSchema.parse(payload ?? {});
  const summary = await replayErasures(deps, { ...(since === undefined ? {} : { since }), signal });
  warn('erasure replay', { status: summary.status, entries: summary.entries, replayed: summary.replayed, subjects: summary.deleted.subjects });
  if (summary.next_since !== null) await addJob(deps.db, 'erasure.replay', { payload: { since: summary.next_since }, jobKey: 'system:erasure.replay' });
};
