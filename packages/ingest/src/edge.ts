import type { EdgeAuthContext } from '@waggle/contracts/domain';
import type { ReasonCode } from '@waggle/contracts/enums';
import { type EdgeBatchItem, EdgeBatchItemSchema, edgeArrivalDedupeKey } from '@waggle/contracts/ingest';
import { type Database, type TenantTx, withTenantTx } from '@waggle/db';
import { type Kysely, sql } from 'kysely';
import { claimDedupe } from './dedupe';
import { EventRejection } from './errors';
import { isCountedTraffic, storableRef } from './handlers/arrival';
import { checkOccurredAt, settle } from './process-event';
import { incrementRollup } from './rollups';
import { insertEvent } from './stored-event';
import type { Warnings } from './warnings';

type MatchedItem = EdgeBatchItem & { org_id: string; program_id: string; placement_ref_id: string };

function isMatched(item: EdgeBatchItem): item is MatchedItem {
  return item.org_id !== null;
}

/**
 * Counts the items no tenant owns: a host with an unknown code. They go to a table without tenants, because
 * any org_id written for them would be made up (V3 §4.2). Returns the result of each such item by index.
 */
export async function countUnknownRefs(
  db: Kysely<Database>,
  items: readonly unknown[],
  receivedAt: Date,
  warnings: Warnings,
): Promise<ReadonlyMap<number, ReasonCode>> {
  const results = new Map<number, ReasonCode>();
  const groups = new Map<string, { hostId: string; day: string; indexes: number[] }>();
  const seen = new Set<string>();
  for (const [index, input] of items.entries()) {
    const parsed = EdgeBatchItemSchema.safeParse(input);
    if (!parsed.success || isMatched(parsed.data)) continue;
    const item = parsed.data;
    const problem = checkOccurredAt(item.occurred_at, receivedAt);
    if (problem || seen.has(item.event_id)) {
      results.set(index, problem ?? 'duplicate_event');
      continue;
    }
    seen.add(item.event_id);
    const day = item.occurred_at.slice(0, 10);
    const key = `${item.host_id}:${day}`;
    const group = groups.get(key) ?? { hostId: item.host_id, day, indexes: [] };
    group.indexes.push(index);
    groups.set(key, group);
  }

  // Sorted, so two concurrent batches lock the shared counters in the same order.
  const sorted = [...groups].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, group]) => group);
  if (sorted.length === 0) return results;
  const reason = await settle(warnings, async () => {
    await db
      .insertInto('edge_unknown_ref_daily')
      .values(sorted.map(({ hostId, day, indexes }) => ({ host_id: hostId, day, hit_count: indexes.length })))
      .onConflict((oc) =>
        oc.columns(['host_id', 'day']).doUpdateSet({
          hit_count: sql`edge_unknown_ref_daily.hit_count + excluded.hit_count`,
          updated_at: sql`now()`,
        }),
      )
      .execute();
    return 'accepted';
  });
  for (const { indexes } of sorted) for (const index of indexes) results.set(index, reason);
  return results;
}

/** Records one click that the edge matched to a placement. */
export async function ingestEdgeItem(db: Kysely<Database>, ctx: EdgeAuthContext, input: unknown, warnings: Warnings): Promise<ReasonCode> {
  const parsed = EdgeBatchItemSchema.safeParse(input);
  if (!parsed.success || !isMatched(parsed.data)) return 'invalid_schema';
  const item = parsed.data;
  const problem = checkOccurredAt(item.occurred_at, new Date(ctx.receivedAt));
  if (problem) return problem;
  return settle(warnings, () => withTenantTx(db, item.org_id, (trx) => recordEdgeClick(trx, item, warnings)));
}

async function recordEdgeClick(trx: TenantTx, item: MatchedItem, warnings: Warnings): Promise<'accepted' | 'duplicate'> {
  // The push is authenticated as a whole, so each item still has to prove that its ids belong together.
  const { rows } = await sql<{
    source_bucket_id: string; campaign_id: string | null; is_nurture: boolean; timezone: string; is_retired: boolean; link_version_id: string | null;
  }>`
    select p.source_bucket_id, p.campaign_id, p.is_nurture, g.timezone,
      (p.retired_at is not null and p.retired_at <= ${item.occurred_at}::timestamptz) as is_retired,
      (select v.id from link_version v
        where v.org_id = p.org_id and v.placement_ref_id = p.id and v.effective_from <= ${item.occurred_at}::timestamptz
        order by v.effective_from desc, v.version desc limit 1) as link_version_id
    from placement_ref p
    join program g on g.org_id = p.org_id and g.id = p.program_id
    join organization o on o.id = p.org_id and o.status = 'active'
    where p.org_id = ${item.org_id} and p.id = ${item.placement_ref_id} and p.program_id = ${item.program_id}
      and p.ref_code = ${item.ref_code.toUpperCase()}
  `.execute(trx);
  const placement = rows[0];
  if (!placement) throw new EventRejection('forbidden_scope');
  if (placement.is_retired) throw new EventRejection('retired_ref');
  if (placement.is_nurture !== item.is_nurture) warnings.add('nurture_mismatch');

  const key = edgeArrivalDedupeKey({ placementRefId: item.placement_ref_id, clickId: item.click_id, eventId: item.event_id });
  if (!(await claimDedupe(trx, { orgId: item.org_id, key, occurredAt: item.occurred_at, subjectIdHash: null }))) return 'duplicate';
  await insertEvent(trx, {
    orgId: item.org_id,
    programId: item.program_id,
    connectorId: null,
    eventId: item.event_id,
    eventType: 'arrival',
    occurredAt: item.occurred_at,
    // Follows from the endpoint that was used, never from the item (V3 §4.2).
    provenance: 'edge_measured',
    clickOrigin: 'edge_redirect',
    trafficClass: item.traffic_class,
    deviceClass: item.device_class,
    refCode: item.ref_code.toUpperCase(),
    clickId: item.click_id,
    refIntegrity: item.ref_integrity,
    registryStatus: 'verified',
    linkVersionId: placement.link_version_id,
    payload: { host_id: item.host_id, via: storableRef(item.via_ref), is_nurture: placement.is_nurture },
  });
  if (isCountedTraffic(item.traffic_class)) {
    await incrementRollup(
      trx,
      {
        orgId: item.org_id,
        program: { id: item.program_id, timezone: placement.timezone },
        placement: { id: item.placement_ref_id, sourceBucketId: placement.source_bucket_id, campaignId: placement.campaign_id },
        occurredAt: item.occurred_at,
        clickOrigin: 'edge_redirect',
        provenance: 'edge_measured',
      },
      ['edge_clicks'],
    );
  }
  return 'accepted';
}
