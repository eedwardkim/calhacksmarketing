import type { BetterAuthOptions } from 'better-auth';

type DatabaseOptions = NonNullable<BetterAuthOptions['database']>;

/** `schemaName` exists only on the `{ db | dialect, type }` forms of `database`; a bare pg.Pool cannot carry it. */
type KyselyDatabaseOptions = Extract<DatabaseOptions, { db: unknown; type: unknown }>;

export type BetterAuthBaseOptions = Omit<BetterAuthOptions, 'database'> & {
  database: Omit<KyselyDatabaseOptions, 'db'>;
};

/**
 * Frozen Better Auth settings (V3 §5.1). Migrations own the `auth` schema, so every caller must use
 * exactly these. Merge `database` instead of replacing it, or the queries leave the `auth` schema:
 *
 *     const base = betterAuthBaseOptions();
 *     betterAuth({ ...base, database: { ...base.database, db }, secret, baseURL });
 *
 * With `type: 'postgres'` the 'uuid' strategy omits the id on insert and relies on the column default.
 */
export function betterAuthBaseOptions() {
  return {
    database: { type: 'postgres', schemaName: 'auth' },
    advanced: { database: { generateId: 'uuid' } },
    telemetry: { enabled: false },
    user: {
      additionalFields: {
        deletedAt: { type: 'date', fieldName: 'deleted_at', required: false, input: false },
      },
    },
  } as const satisfies BetterAuthBaseOptions;
}
