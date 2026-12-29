import { type Kysely, sql, type Transaction } from 'kysely';
import type { Database } from './database';
import type { RuntimeRole } from './pools';

export type TenantTx = Transaction<Database>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAVEPOINT_NAME = /^[a-z][a-z0-9_]{0,62}$/;

/**
 * The only way application code may touch tenant tables (V3 §5.1).
 *
 * Runs `fn` in one transaction whose RLS context is `orgId`. The setting is transaction-local, so a
 * pooled connection can never carry one tenant's context into another tenant's request. Commits when
 * `fn` resolves; rolls back, rethrows and releases the connection when it does not.
 */
export async function withTenantTx<T>(db: Kysely<Database>, orgId: string, fn: (trx: TenantTx) => Promise<T>): Promise<T> {
  if (!UUID.test(orgId)) throw new TypeError('withTenantTx requires a UUID organization id');
  return db.transaction().execute(async (trx) => {
    await sql`select set_config('app.org_id', ${orgId.toLowerCase()}, true)`.execute(trx);
    return fn(trx);
  });
}

/**
 * Runs `fn` inside a SAVEPOINT and rolls back to it on failure, leaving the outer transaction usable.
 * Required wherever a unique violation is an expected outcome: 23505 otherwise aborts everything (V3 §3.4).
 */
export async function withSavepoint<T>(trx: TenantTx, name: string, fn: () => Promise<T>): Promise<T> {
  if (!SAVEPOINT_NAME.test(name)) throw new TypeError('invalid savepoint name');
  await sql`savepoint ${sql.raw(name)}`.execute(trx);
  try {
    const result = await fn();
    await sql`release savepoint ${sql.raw(name)}`.execute(trx);
    return result;
  } catch (error) {
    await sql`rollback to savepoint ${sql.raw(name)}`.execute(trx);
    throw error;
  }
}

export interface PgErrorShape {
  code: string;
  constraint?: string;
}

export function isPgError(error: unknown, code: string, constraint?: string): error is PgErrorShape {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as Partial<PgErrorShape>;
  return candidate.code === code && (constraint === undefined || candidate.constraint === constraint);
}

/**
 * Fails closed if a runtime process was given the wrong credentials: a superuser, a BYPASSRLS role or
 * simply another role would silently disable tenant isolation.
 */
export async function assertRuntimeRole(db: Kysely<Database>, expected: RuntimeRole): Promise<void> {
  const { rows } = await sql<{ name: string; privileged: boolean }>`
    select rolname as name, (rolsuper or rolbypassrls) as privileged from pg_roles where rolname = current_user
  `.execute(db);
  const role = rows[0];
  if (!role || role.name !== expected || role.privileged) {
    throw new Error(`database connection must use the unprivileged ${expected} role`);
  }
}
