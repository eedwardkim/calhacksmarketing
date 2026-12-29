import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { POOL_MIGRATOR_MAX, POOL_WEB_MAX, POOL_WORKER_MAX } from '@waggle/contracts/constants';
import type { Database } from './database';

export type RuntimeRole = 'app_web' | 'app_worker';

const INT8 = 20;
const DATE = 1082;

/**
 * Per-pool parsers, so other users of `pg` in the same process keep their defaults.
 *  - bigint becomes a number (cents and counters stay far below 2^53) and throws if it would lose precision
 *  - date stays 'YYYY-MM-DD'; the default parser would shift it into the server's local time zone
 */
const typeParsers: pg.CustomTypesConfig = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary') => {
    if (oid === INT8) return parseSafeInteger;
    if (oid === DATE) return (value: string) => value;
    return pg.types.getTypeParser(oid, format as 'text');
  }) as pg.CustomTypesConfig['getTypeParser'],
};

function parseSafeInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new RangeError('bigint value exceeds the safe integer range');
  return parsed;
}

export interface PoolOptions {
  connectionString: string;
  max?: number;
  /** Hard ceiling for a statement; protects the small connection budget (V3 §10). */
  statementTimeoutMs?: number;
}

function createPool(applicationName: string, defaultMax: number, options: PoolOptions): pg.Pool {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    max: options.max ?? defaultMax,
    application_name: applicationName,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
    statement_timeout: options.statementTimeoutMs,
    types: typeParsers,
  });
  // An idle connection dropped by the server must not crash the process; the next query reconnects.
  pool.on('error', (error) => console.error(`[db] idle ${applicationName} connection failed: ${error.name}`));
  return pool;
}

/** `app_web` pool (max 6), shared with Better Auth. */
export const createAppWebPool = (options: PoolOptions): pg.Pool => createPool('waggle-web', POOL_WEB_MAX, options);

/** `app_worker` pool (max 4). */
export const createAppWorkerPool = (options: PoolOptions): pg.Pool => createPool('waggle-worker', POOL_WORKER_MAX, options);

/** `migrator` pool (max 1): deployments, partition maintenance and synthetic seeding only. */
export const createMigratorPool = (options: PoolOptions): pg.Pool => createPool('waggle-migrator', POOL_MIGRATOR_MAX, options);

export function createDb(pool: pg.Pool): Kysely<Database> {
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}
