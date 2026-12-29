import { EVENT_RETENTION_MONTHS } from '@waggle/contracts/constants';
import { bucketMonth, type DedupeKey } from '@waggle/contracts/ingest';
import type { TenantTx } from '@waggle/db';
import { sql } from 'kysely';

/**
 * Returns false when the key was seen before. A concurrent claim of the same key waits for the first
 * transaction, so a claim that was rolled back does not block the retry.
 *
 * A late event is kept from today, not from occurred_at: its replays arrive late as well.
 */
export async function claimDedupe(
  trx: TenantTx,
  input: { orgId: string; key: DedupeKey; occurredAt: string; subjectIdHash: string | null },
): Promise<boolean> {
  const result = await trx
    .insertInto('event_dedupe')
    .values({
      org_id: input.orgId,
      bucket_month: bucketMonth(input.occurredAt),
      ...input.key,
      subject_id_hash: input.subjectIdHash,
      expires_at: sql<Date>`greatest(${input.occurredAt}::timestamptz, now()) + make_interval(months => ${EVENT_RETENTION_MONTHS})`,
    })
    .onConflict((oc) => oc.doNothing())
    .executeTakeFirst();
  return result.numInsertedOrUpdatedRows === 1n;
}
