import { setTimeout as sleep } from 'node:timers/promises';
import type { Pool } from 'pg';

/** Any fixed number will do, as long as nothing else in this database uses the same one. */
const LOCK_KEY = 'waggle.worker.run_once';
const POLL_MS = 2_000;

export interface RunLock {
  /** Aborts when the connection that holds the lock is gone, because another run can then start. */
  lost: AbortSignal;
  release(): Promise<void>;
}

/**
 * Lets one run at a time through. The lock belongs to a session, so it disappears with the process, however
 * that ends. It takes one connection of the pool: the whole worker stays within WORKER_POOL_MAX.
 */
export async function acquireRunLock(pool: Pool, waitMs = 0): Promise<RunLock | null> {
  const client = await pool.connect();
  const lost = new AbortController();
  const onError = () => lost.abort();
  client.on('error', onError);
  const release = async (unlock: boolean) => {
    client.off('error', onError);
    // Closed and not returned: a session lock would otherwise survive in the pool if the unlock failed.
    try {
      if (unlock) await client.query('select pg_advisory_unlock(hashtextextended($1, 0))', [LOCK_KEY]);
    } finally {
      client.release(true);
    }
  };

  const deadline = Date.now() + waitMs;
  try {
    for (;;) {
      const { rows } = await client.query<{ locked: boolean }>('select pg_try_advisory_lock(hashtextextended($1, 0)) as locked', [LOCK_KEY]);
      if (rows[0]?.locked) return { lost: lost.signal, release: () => release(true) };
      if (Date.now() + POLL_MS > deadline) break;
      await sleep(POLL_MS);
    }
  } catch (error) {
    await release(false);
    throw error;
  }
  await release(false);
  return null;
}
