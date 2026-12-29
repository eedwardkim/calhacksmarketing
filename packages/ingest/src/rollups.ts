import type { ClickOrigin, Provenance } from '@waggle/contracts/enums';
import type { TenantTx } from '@waggle/db';
import { sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';

export type RollupCounter = 'edge_clicks' | 'origin_arrivals' | 'carry_hits' | 'shared_touches' | 'unknown_ref_hits';

export interface RollupPlacement {
  id: string;
  sourceBucketId: string;
  campaignId: string | null;
}

/** Adds one to each named counter of the row for that day in the program's time zone (V3 §3.4, §5.3). */
export async function incrementRollup(
  trx: TenantTx,
  row: {
    orgId: string;
    program: { id: string; timezone: string };
    placement: RollupPlacement | null;
    occurredAt: string;
    clickOrigin: ClickOrigin;
    provenance: Provenance;
  },
  counters: readonly RollupCounter[],
): Promise<void> {
  if (counters.length === 0) return;
  const columns = sql.join(counters.map((counter) => sql.ref(counter)));
  const updates = sql.join(counters.map((counter) => sql`${sql.ref(counter)} = rollup_daily.${sql.ref(counter)} + 1`));
  await sql`
    insert into rollup_daily (
      id, org_id, program_id, day, source_bucket_id, placement_ref_id, campaign_id, click_origin, provenance, ${columns})
    values (
      ${uuidv7()}, ${row.orgId}, ${row.program.id}, (${row.occurredAt}::timestamptz at time zone ${row.program.timezone})::date,
      ${row.placement?.sourceBucketId ?? null}, ${row.placement?.id ?? null}, ${row.placement?.campaignId ?? null},
      ${row.clickOrigin}, ${row.provenance}, ${sql.join(counters.map(() => sql.lit(1)))})
    on conflict on constraint uq_rollup_daily_key do update set ${updates}
  `.execute(trx);
}
