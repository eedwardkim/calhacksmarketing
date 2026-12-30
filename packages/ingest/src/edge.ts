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

/** Hits on unknown refs of one host on one UTC day. */
export interface UnknownRefCount {
  hostId: string;
  day: string;
  hits: number;
}

/**
 * Collects the items no tenant owns: a host with an unknown code. Each event_id counts once per tally, and
 * nothing is written before upsertUnknownRefCounts.
 */
export class UnknownRefTally {
  private readonly seen = new Set<string>();
  private readonly groups = new Map<string, UnknownRefCount>();

  constructor(private readonly receivedAt: Date) {}

  /** Null for anything but a well-formed unknown ref. ingestEdgeItem settles those. */
  add(input: unknown): 'ok' | 'duplicate_event' | 'future_timestamp' | 'invalid_timestamp' | null {
    const parsed = EdgeBatchItemSchema.safeParse(input);
    if (!parsed.success || isMatched(parsed.data)) return null;
    const item = parsed.data;
    const problem = checkOccurredAt(item.occurred_at, this.receivedAt);
    if (problem) return problem;
    if (this.seen.has(item.event_id)) return 'duplicate_event';
    this.seen.add(item.event_id);
    // The schema allows both cases. Two spellings of one host would hit the same row twice in one statement.
    const hostId = item.host_id.toLowerCase();
    const day = item.occurred_at.slice(0, 10);
    const key = `${hostId}:${day}`;
    const group = this.groups.get(key) ?? { hostId, day, hits: 0 };
    group.hits += 1;
    this.groups.set(key, group);
    return 'ok';
  }

  counts(): UnknownRefCount[] {
    return [...this.groups.values()];
  }
}

/**
 * Adds to the daily counters, in a table without tenants, because any org_id written for these hits would be
 * made up (V3 §4.2). The counters cannot recognize a repeat: a caller that may run again has to commit them
 * together with its own record of being done.
 */
export async function upsertUnknownRefCounts(db: Kysely<Database>, counts: readonly UnknownRefCount[]): Promise<void> {
  if (counts.length === 0) return;
  // Sorted, so two concurrent writers lock the shared counters in the same order.
  const keyOf = ({ hostId, day }: UnknownRefCount) => `${hostId}:${day}`;
  const sorted = [...counts].sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
  await db
    .insertInto('edge_unknown_ref_daily')
    .values(sorted.map(({ hostId, day, hits }) => ({ host_id: hostId, day, hit_count: hits })))
    .onConflict((oc) =>
      oc.columns(['host_id', 'day']).doUpdateSet({
        hit_count: sql`edge_unknown_ref_daily.hit_count + excluded.hit_count`,
        updated_at: sql`now()`,
      }),
    )
    .execute();
}

/** Counts the unknown refs of one push. Returns the result of each such item by index. */
export async function countUnknownRefs(
  db: Kysely<Database>,
  items: readonly unknown[],
  receivedAt: Date,
  warnings: Warnings,
): Promise<ReadonlyMap<number, ReasonCode>> {
  const results = new Map<number, ReasonCode>();
  const tally = new UnknownRefTally(receivedAt);
  const counted: number[] = [];
  for (const [index, input] of items.entries()) {
    const outcome = tally.add(input);
    if (outcome === 'ok') counted.push(index);
    else if (outcome !== null) results.set(index, outcome);
  }
  if (counted.length === 0) return results;
  const reason = await settle(warnings, async () => {
    await upsertUnknownRefCounts(db, tally.counts());
    return 'accepted';
  });
  for (const index of counted) results.set(index, reason);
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
