import { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { ACA_JOB_TIMEOUT_S } from '@waggle/contracts/constants';
import type { WorkerEnv } from '@waggle/contracts/env';
import { assertRuntimeRole, createAppWorkerPool, createDb } from '@waggle/db';
import { Logger, runOnce as runGraphileOnce, type WorkerEvents, type WorkerPool } from 'graphile-worker';
import { createWorkerContainer, type WorkerDeps } from './container';
import { ensureScheduledJobs, unlockAbandonedJobs } from './jobs';
import { alert, errorClassOf, warn } from './report';
import { acquireRunLock } from './run-lock';
import { createWorkerTasks } from './tasks';

/** Container Apps kills the replica at ACA_JOB_TIMEOUT_S. These leave room to finish and to release everything. */
const BUDGET_MS = (ACA_JOB_TIMEOUT_S - 50) * 1_000;
const HARD_STOP_MS = (ACA_JOB_TIMEOUT_S - 20) * 1_000;
const STATEMENT_TIMEOUT_MS = 60_000;
const POOL_END_TIMEOUT_MS = 5_000;
const OUT_OF_TIME = 'the run is out of time';
/** One for the run lock and one that is always free for graphile-worker's own bookkeeping. */
const RESERVED_CONNECTIONS = 2;

export interface RunOnceOptions {
  /** Replaces members of the container, for example the object stores. */
  overrides?: Partial<WorkerDeps>;
  now?: Date;
  budgetMs?: number;
}

export interface RunOnceResult {
  /** `skipped` means that another run holds the lock, which is a normal and successful outcome. */
  status: 'done' | 'skipped' | 'out_of_time';
  succeeded: number;
  failed: number;
}

export interface WorkerSession {
  deps: WorkerDeps;
  pool: ReturnType<typeof createAppWorkerPool>;
  /** Aborts when the time is up or the lock is lost. Jobs look at it between batches. */
  signal: AbortSignal;
}

/** Connects as app_worker, takes the run lock and gives everything back whatever happens. */
export async function withWorkerSession<T>(
  env: WorkerEnv, { overrides, budgetMs = BUDGET_MS, waitMs = 0 }: RunOnceOptions & { waitMs?: number }, run: (session: WorkerSession) => Promise<T>,
): Promise<T | null> {
  if (env.WORKER_POOL_MAX <= RESERVED_CONNECTIONS) throw new Error(`WORKER_POOL_MAX must be greater than ${RESERVED_CONNECTIONS}`);
  const pool = createAppWorkerPool({ connectionString: env.WORKER_DATABASE_URL, max: env.WORKER_POOL_MAX, statementTimeoutMs: STATEMENT_TIMEOUT_MS });
  // graphile-worker insists on it: an error on a connection that is checked out would otherwise end the process.
  pool.on('connect', (client) => client.on('error', (error) => warn('a connection failed', { error_class: errorClassOf(error) })));
  try {
    const db = createDb(pool);
    await assertRuntimeRole(db, 'app_worker');
    const lock = await acquireRunLock(pool, waitMs);
    if (!lock) return null;
    const timeUp = new AbortController();
    const timer = setTimeout(() => timeUp.abort(), budgetMs);
    try {
      return await run({ deps: { ...createWorkerContainer(env, db), ...overrides }, pool, signal: AbortSignal.any([timeUp.signal, lock.lost]) });
    } finally {
      clearTimeout(timer);
      await lock.release();
    }
  } finally {
    // A statement that was abandoned at the hard stop may still be running, and the process ends right after this.
    await Promise.race([pool.end(), sleep(POOL_END_TIMEOUT_MS, undefined, { ref: false })]);
  }
}

/** One pass over the job queue (V3 §9.4): works off what is due, then exits. */
export async function runOnce(env: WorkerEnv, options: RunOnceOptions = {}): Promise<RunOnceResult> {
  const result = await withWorkerSession(env, options, async ({ deps, pool, signal }): Promise<RunOnceResult> => {
    const abandoned = await unlockAbandonedJobs(deps.db);
    if (abandoned > 0) warn('jobs of an earlier run were unlocked', { jobs: abandoned });
    await ensureScheduledJobs(deps.db, options.now ?? new Date());

    const events: WorkerEvents = new EventEmitter();
    const counts = { succeeded: 0, failed: 0 };
    let workers: WorkerPool | undefined;
    events.on('pool:create', ({ workerPool }) => (workers = workerPool));
    events.on('job:success', () => (counts.succeeded += 1));
    events.on('job:error', () => (counts.failed += 1));
    // Nobody will try again. An erasure that ends here has not happened.
    events.on('job:failed', ({ job, error }) => alert('job_failed_permanently', { task: job.task_identifier, job_id: job.id, error_class: errorClassOf(error) }));

    // Rejections surface through the run itself, which is awaited below.
    const ignore = () => undefined;
    const stop = () => void Promise.resolve(workers?.gracefulShutdown(OUT_OF_TIME)).catch(ignore);
    signal.addEventListener('abort', stop, { once: true });
    const hardStop = setTimeout(() => void Promise.resolve(workers?.forcefulShutdown(OUT_OF_TIME)).catch(ignore), HARD_STOP_MS);
    try {
      await runGraphileOnce({
        pgPool: pool,
        concurrency: env.WORKER_POOL_MAX - RESERVED_CONNECTIONS,
        noHandleSignals: true,
        taskList: createWorkerTasks(deps, signal),
        events,
        logger: quietLogger,
      });
    } finally {
      clearTimeout(hardStop);
      signal.removeEventListener('abort', stop);
    }
    return { status: signal.aborted ? 'out_of_time' : 'done', ...counts };
  });
  return result ?? { status: 'skipped', succeeded: 0, failed: 0 };
}

/** Only what needs attention. The message of a failed job is its error class, see createWorkerTasks. */
const quietLogger = new Logger(() => (level, message) => {
  if (level === 'error') console.error(`[worker] ${message}`);
  else if (level === 'warning') console.warn(`[worker] ${message}`);
});
