import { sql } from 'kysely';
import type { ENQUEUEABLE_TASKS } from '@waggle/contracts/constants';
import type { TenantTx } from './tenant';

export interface EnqueueJobInput {
  task: (typeof ENQUEUEABLE_TASKS)[number];
  orgId: string;
  payload?: Record<string, unknown>;
  runAt?: Date;
  /** Unique within the organization; the stored key is prefixed with the organization id. */
  jobKey?: string;
  jobKeyMode?: 'replace' | 'preserve_run_at' | 'unsafe_dedupe';
}

/**
 * Enqueues an allowlisted job through public.enqueue_worker_job (V3 §5.1).
 *
 * graphile-worker job keys are global, so an unprefixed key would let one tenant replace another
 * tenant's pending job. Returns null when a locked job prevented the replacement.
 */
export async function enqueueWorkerJob(trx: TenantTx, input: EnqueueJobInput): Promise<number | null> {
  const orgId = input.orgId.toLowerCase();
  const payload = JSON.stringify({ ...input.payload, org_id: orgId });
  const jobKey = input.jobKey === undefined ? null : `${orgId}:${input.jobKey}`;
  const { rows } = await sql<{ id: number | null }>`
    select public.enqueue_worker_job(
      ${input.task}, ${payload}::jsonb, coalesce(${input.runAt ?? null}::timestamptz, now()),
      ${jobKey}, ${input.jobKeyMode ?? 'replace'}) as id
  `.execute(trx);
  return rows[0]?.id ?? null;
}
