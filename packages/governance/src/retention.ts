import {
  APPLICANT_LINKAGE_TTL_MONTHS, ATTRIBUTION_RUN_PURGE_DAYS, EVENT_RETENTION_MONTHS, LINKEDIN_ORG_TTL_D, LINKEDIN_PAGE_TTL_D, LINKEDIN_POST_TTL_D,
} from '@waggle/contracts/constants';
import { type Database, type TenantTx, withTenantTx } from '@waggle/db';
import { type Kysely, type RawBuilder, sql } from 'kysely';
import { eraseSubjects } from './erasure';

// The retention matrix of V3 §5.4 as plain deletes. Partitions are the migrator's business: this role has no DDL.

const ROWS_PER_STATEMENT = 1_000;
/** A run may cascade to thousands of credits, and one statement has 60 seconds. */
const RUNS_PER_STATEMENT = 50;
const SUBJECTS_PER_STATEMENT = 200;
/** How long after a close late events may still be sent again. */
const DEDUPE_POST_CLOSE_DAYS = 60;

/** Any other type counts as a post. A connector for provider-restricted data has to add its own types here. */
const ORG_PROFILE_TYPES = ['organization', 'organization_profile', 'org_profile'];
const PAGE_REPORT_TYPES = ['page', 'page_report', 'page_statistics'];

interface Step {
  /** Also the name of the counter. */
  name: string;
  /** Fewer rows than this mean that nothing is left. */
  size: number;
  run: (trx: TenantTx, orgId: string) => Promise<number>;
}

const days = (count: number) => sql`make_interval(days => ${count}::int)`;
const isPastDate = sql`r.delete_by <= now()`;
const isRestricted = sql`r.provenance = 'linkedin_api'`;
/** Over for so long that nobody may be linked to it any more. */
const isLongOver = sql`p.program_end_at <= now() - make_interval(months => ${APPLICANT_LINKAGE_TTL_MONTHS}::int)`;

const restrictedLimitOf = (objectType: string) => sql`case
  when lower(${sql.ref(objectType)}) = any(${ORG_PROFILE_TYPES}::text[]) then ${days(LINKEDIN_ORG_TTL_D)}
  when lower(${sql.ref(objectType)}) = any(${PAGE_REPORT_TYPES}::text[]) then ${days(LINKEDIN_PAGE_TTL_D)}
  else ${days(LINKEDIN_POST_TTL_D)} end`;

/** Whichever comes first: a date that a connector stored too late must not extend the provider's limit. */
const isRestrictedDue = (since: string) => sql`${isPastDate} or (${isRestricted} and ${sql.ref(`r.${since}`)} <= now() - ${days(LINKEDIN_POST_TTL_D)})`;

/** Deletes rows for which `due` holds, a condition on alias `r`. */
function deleteWhere(table: string, due: RawBuilder<unknown>, { key = ['id'], size = ROWS_PER_STATEMENT, name = table } = {}): Step {
  const keyOf = (alias: string) => sql.join(key.map((column) => sql.ref(`${alias}.${column}`)));
  return {
    name,
    size,
    run: async (trx, orgId) => {
      const { numAffectedRows } = await sql`
        delete from ${sql.table(table)} d where d.org_id = ${orgId} and (${keyOf('d')}) in (
          select ${keyOf('r')} from ${sql.table(table)} r where r.org_id = ${orgId} and (${due}) limit ${size})
      `.execute(trx);
      return Number(numAffectedRows ?? 0n);
    },
  };
}

const purgeObjects: Step = {
  name: 'external_object',
  size: ROWS_PER_STATEMENT,
  run: async (trx, orgId) => {
    // The table has no time of insertion, but the id is a UUIDv7. A sync that refreshes an object has to
    // write a new row.
    const { rows } = await sql<{ id: string }>`
      select r.id from external_object r
      where r.org_id = ${orgId} and (${isPastDate} or (${isRestricted}
        and to_timestamp(('x' || lpad(left(replace(r.id::text, '-', ''), 12), 16, '0'))::bit(64)::bigint / 1000.0)
          <= now() - ${restrictedLimitOf('r.object_type')}))
      limit ${ROWS_PER_STATEMENT}
    `.execute(trx);
    if (rows.length === 0) return 0;
    const ids = rows.map((row) => row.id);
    // A measurement of an object is a copy derived from it.
    await trx.deleteFrom('metric_snapshot').where('org_id', '=', orgId).where('external_object_id', 'in', ids).execute();
    await trx.deleteFrom('external_object').where('org_id', '=', orgId).where('id', 'in', ids).execute();
    return ids.length;
  },
};

const purgeRestrictedCosts: Step = {
  name: 'cost_entry',
  size: ROWS_PER_STATEMENT,
  run: async (trx, orgId) => {
    const { rows } = await sql<{ id: string }>`
      select r.id from cost_entry r
      where r.org_id = ${orgId} and ${isRestricted} and r.created_at <= now() - ${days(LINKEDIN_POST_TTL_D)}
      limit ${ROWS_PER_STATEMENT}
    `.execute(trx);
    if (rows.length === 0) return 0;
    const ids = rows.map((row) => row.id);
    // An entry that one of these replaced stays superseded, only without naming its successor.
    await trx.updateTable('cost_entry').set({ superseded_by_id: null }).where('org_id', '=', orgId).where('superseded_by_id', 'in', ids).execute();
    await trx.deleteFrom('cost_entry').where('org_id', '=', orgId).where('id', 'in', ids).execute();
    return ids.length;
  },
};

/** Ruling C-2 (V3 §5.4). Active, committed and running runs are never touched, whatever their age. */
const purgeAttributionRuns: Step = {
  name: 'attribution_run',
  size: RUNS_PER_STATEMENT,
  run: async (trx, orgId) => {
    const { numAffectedRows } = await sql`
      delete from attribution_run d
      using (
        select r.org_id, r.id from attribution_run r
        where r.org_id = ${orgId}
          and r.status in ('superseded', 'failed')
          and coalesce(r.committed_at, r.started_at) < now() - ${days(ATTRIBUTION_RUN_PURGE_DAYS)}
          and not exists (select from program p where p.org_id = r.org_id and p.active_attribution_run_id = r.id)
        order by coalesce(r.committed_at, r.started_at), r.id
        limit ${RUNS_PER_STATEMENT}) doomed
      where d.org_id = doomed.org_id and d.id = doomed.id
    `.execute(trx);
    return Number(numAffectedRows ?? 0n);
  },
};

const isOfProgramLongOver = sql`exists (select from program p where p.org_id = r.org_id and p.id = r.program_id and ${isLongOver})`;

const unlinkCohorts: Step = {
  name: 'series_cohort_membership',
  size: ROWS_PER_STATEMENT,
  run: async (trx, orgId) => {
    const { numAffectedRows } = await sql`
      update series_cohort_membership d set ledger_hash = null
      where d.org_id = ${orgId} and d.id in (
        select r.id from series_cohort_membership r where r.org_id = ${orgId} and r.ledger_hash is not null and ${isOfProgramLongOver}
        limit ${ROWS_PER_STATEMENT})
    `.execute(trx);
    return Number(numAffectedRows ?? 0n);
  },
};

/** Subjects that no program still needs. Whoever also took part in a later one stays until that one is long over. */
const purgeSubjects: Step = {
  name: 'subject',
  size: SUBJECTS_PER_STATEMENT,
  run: async (trx, orgId) => {
    const isUsedBy = (table: string) => sql`exists (
      select from ${sql.table(table)} u join program p on p.org_id = u.org_id and p.id = u.program_id
      where u.org_id = r.org_id and u.subject_id = r.id and (${isLongOver}) is not true)`;
    const { rows } = await sql<{ id: string }>`
      select r.id from subject r join program p on p.org_id = r.org_id and p.id = r.first_seen_program_id
      where r.org_id = ${orgId} and (${isPastDate}
        or (${isLongOver} and not ${isUsedBy('touch')} and not ${isUsedBy('conversion')} and not ${isUsedBy('event')}))
      limit ${SUBJECTS_PER_STATEMENT}
    `.execute(trx);
    await eraseSubjects(trx, orgId, rows.map((row) => row.id));
    return rows.length;
  },
};

/** In this order: whatever refers to a row goes before the row. */
const STEPS: readonly Step[] = [
  deleteWhere('message_hash_log', isPastDate),
  deleteWhere('metric_snapshot', sql`${isPastDate} or (${isRestricted} and r.observed_at <= now() - coalesce(
    (select ${restrictedLimitOf('o.object_type')} from external_object o where o.org_id = r.org_id and o.id = r.external_object_id),
    ${days(LINKEDIN_POST_TTL_D)}))`),
  purgeObjects,
  deleteWhere('insight', isRestrictedDue('created_at')),
  deleteWhere('rollup_daily', isRestrictedDue('day')),
  deleteWhere('event', isRestrictedDue('occurred_at'), { key: ['occurred_at', 'id'] }),
  purgeRestrictedCosts,
  purgeAttributionRuns,
  deleteWhere('touch', sql`${isPastDate} or ${isOfProgramLongOver}`),
  deleteWhere('conversion', sql`${isPastDate} or ${isOfProgramLongOver}`),
  unlinkCohorts,
  purgeSubjects,
  deleteWhere('contact_lead', sql`${isPastDate} or r.opted_out_at <= now() or r.unsubscribed_at <= now()
    or greatest(r.consent_at, r.last_click_at) <= now() - make_interval(months => ${APPLICANT_LINKAGE_TTL_MONTHS}::int)`),
  // Rows do not say which program they belong to, so one recent close holds back those of the whole organization.
  deleteWhere('event_dedupe', sql`r.expires_at <= now() and not exists (
    select from program p where p.org_id = r.org_id and p.program_end_at <= now() and p.program_end_at > now() - ${days(DEDUPE_POST_CLOSE_DAYS)})`, {
    key: ['bucket_month', 'source_namespace', 'dedupe_key'],
  }),
  deleteWhere('rate_limit_bucket', sql`r.expires_at <= now()`, { key: ['bucket_key', 'window_start'] }),
];

export interface PurgeResult {
  /** Rows per table, without tables where nothing was due. */
  counts: Record<string, number>;
  /** False when the signal ended the purge early. What is left is still due the next time. */
  complete: boolean;
}

/** One organization, active or suspended. Every batch commits on its own, so an interrupted run loses nothing. */
export async function purgeOrganization(db: Kysely<Database>, orgId: string, signal?: AbortSignal): Promise<PurgeResult> {
  const counts: Record<string, number> = {};
  for (const step of STEPS) {
    for (;;) {
      if (signal?.aborted) return { counts, complete: false };
      const rows = await withTenantTx(db, orgId, (trx) => step.run(trx, orgId));
      if (rows > 0) counts[step.name] = (counts[step.name] ?? 0) + rows;
      if (rows < step.size) break;
    }
  }
  return { counts, complete: true };
}

/** Daily counters per host, which belong to no organization. */
export async function purgeUnknownRefCounters(db: Kysely<Database>): Promise<number> {
  const { numDeletedRows } = await db
    .deleteFrom('edge_unknown_ref_daily')
    .where('day', '<', sql<string>`((now() at time zone 'UTC') - make_interval(months => ${EVENT_RETENTION_MONTHS}::int))::date`)
    .executeTakeFirst();
  return Number(numDeletedRows);
}

/** Rows that no monthly partition would take. Anything but zero means that partition maintenance has failed. */
export async function countDefaultPartitionRows(db: Kysely<Database>): Promise<{ event: number; eventDedupe: number }> {
  const { rows } = await sql<{ event_default_count: number; event_dedupe_default_count: number }>`select * from public.count_default_partition_rows()`.execute(db);
  const [row] = rows;
  if (!row) throw new Error('count_default_partition_rows() returned nothing');
  return { event: row.event_default_count, eventDedupe: row.event_dedupe_default_count };
}
