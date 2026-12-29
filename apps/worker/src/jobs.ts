import { type Database, type TenantTx } from '@waggle/db';
import { type Kysely, sql } from 'kysely';
import type { WorkerTaskName } from './index';

export interface AddJob {
  payload?: Record<string, unknown>;
  jobKey: string;
  runAt?: Date;
  maxAttempts?: number;
}

/**
 * Adds a job directly: public.enqueue_worker_job is granted to app_web alone. A pending job with the same
 * key is replaced. One that is running keeps going, and the new job runs after it.
 */
export async function addJob(db: Kysely<Database> | TenantTx, task: WorkerTaskName, { payload = {}, jobKey, runAt, maxAttempts }: AddJob): Promise<void> {
  await sql`
    select 1 from graphile_worker.add_job(
      identifier := ${task}::text, payload := ${JSON.stringify(payload)}::json, run_at := ${runAt ?? null}::timestamptz,
      max_attempts := ${maxAttempts ?? null}::int, job_key := ${jobKey}::text)
  `.execute(db);
}

/** With the key that ingest uses for the same job, so that several erasures lead to one rerun. */
export async function addAttributionRerun(trx: TenantTx, orgId: string, programIds: readonly string[]): Promise<void> {
  if (programIds.length === 0) return;
  // The numbers of a sealed cycle no longer change.
  const programs = await trx
    .selectFrom('program').select('id').where('org_id', '=', orgId).where('id', 'in', [...programIds]).where('sealed_at', 'is', null).orderBy('id').execute();
  for (const { id } of programs) {
    await addJob(trx, 'attribution.rerun', { payload: { org_id: orgId.toLowerCase(), program_id: id }, jobKey: `${orgId.toLowerCase()}:attribution:${id}` });
  }
}

// --- Jobs without a sender

/** When the daily jobs become due, in UTC. Off the full hour, where every other schedule starts. */
const DAILY_HOUR = 8;
const DAILY_MINUTE = 17;
export const DAILY_TASKS = ['retention.purge', 'vault.rewrap'] as const satisfies readonly WorkerTaskName[];

export const scheduleKey = (task: WorkerTaskName) => `schedule:${task}`;

export function nextDailyRun(now: Date): Date {
  const next = new Date(now);
  next.setUTCHours(DAILY_HOUR, DAILY_MINUTE, 0, 0);
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

/**
 * The Container Apps job starts this process every few minutes and nothing else keeps time. Every run looks
 * for dead-lettered clicks. A daily job is stored ahead for its next date, so a missed run is made up for.
 */
export async function ensureScheduledJobs(db: Kysely<Database>, now: Date): Promise<void> {
  // A job that has used up its attempts would only lose its key and stay behind as a dead row.
  await sql`
    select graphile_worker.remove_job(key) from graphile_worker.jobs
    where key = any(${['edge.r2_replay' as const, ...DAILY_TASKS].map(scheduleKey)}::text[]) and attempts >= max_attempts and locked_at is null
  `.execute(db);
  await addJob(db, 'edge.r2_replay', { jobKey: scheduleKey('edge.r2_replay'), maxAttempts: 1 });

  const { rows } = await sql<{ key: string }>`select key from graphile_worker.jobs where key = any(${DAILY_TASKS.map(scheduleKey)}::text[])`.execute(db);
  for (const task of DAILY_TASKS) {
    if (!rows.some((row) => row.key === scheduleKey(task))) await addJob(db, task, { jobKey: scheduleKey(task), runAt: nextDailyRun(now) });
  }
}

/**
 * Frees jobs that a killed run left locked; graphile-worker itself waits four hours. Only the holder of the
 * run lock may do this, because for that long no other run can still be working on one.
 */
export async function unlockAbandonedJobs(db: Kysely<Database>): Promise<number> {
  const { rows } = await sql<{ locked_by: string; jobs: number }>`
    select locked_by, count(*)::int as jobs from graphile_worker.jobs where locked_by is not null group by 1
  `.execute(db);
  if (rows.length === 0) return 0;
  await sql`select graphile_worker.force_unlock_workers(${rows.map((row) => row.locked_by)}::text[])`.execute(db);
  return rows.reduce((sum, row) => sum + row.jobs, 0);
}
