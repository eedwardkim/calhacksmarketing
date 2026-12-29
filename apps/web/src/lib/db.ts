import { createAppWebPool, createDb, type Database } from '@waggle/db';
import type { Kysely } from 'kysely';
import { getWebEnv } from './env';

// Stored globally because the dev server re-evaluates modules, and each evaluation would leak a pool.
const globalDb = globalThis as typeof globalThis & { __waggleWebDb?: Kysely<Database> };

/** The single `app_web` pool of this process. Tenant data is reachable only through withTenantTx. */
export function getDb(): Kysely<Database> {
  if (!globalDb.__waggleWebDb) {
    const env = getWebEnv();
    globalDb.__waggleWebDb = createDb(
      createAppWebPool({ connectionString: env.DATABASE_URL, max: env.DB_POOL_MAX, statementTimeoutMs: 15_000 }),
    );
  }
  return globalDb.__waggleWebDb;
}
