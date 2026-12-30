import { readFileSync } from 'node:fs';
import type { Role } from '@waggle/contracts/enums';
import { AuthGuardError } from '@waggle/contracts/errors';
import type { AuthGuardPort, RateLimitPort } from '@waggle/contracts/ports';
import { createAppWebPool, createDb, type Database } from '@waggle/db';
import { createScratchDatabase } from '@waggle/db/testing/scratch';
import type { Kysely } from 'kysely';
import pg from 'pg';
import { inject } from 'vitest';
import type { RouteDeps, RouteHandler } from './http';

// Test support for the L3 routes. No route imports it.

declare module 'vitest' {
  export interface ProvidedContext {
    templateDatabase: string;
  }
}

interface TenantFixture {
  org_id: string;
  tables: { table: string; rows: Record<string, unknown>[] }[];
}

const GOLDEN = new URL('../../../../../../../infra/fixtures/golden/', import.meta.url);
const readTenant = (name: string) => JSON.parse(readFileSync(new URL(`${name}.json`, GOLDEN), 'utf8')) as TenantFixture;

/** Two tenants that differ in stages, capabilities, currency, time zone and labor rate. Ids: see the JSON. */
export const TENANTS = { hive: readTenant('org_hive_demo'), nonHive: readTenant('org_non_hive') };
export type TenantName = keyof typeof TENANTS;

export function idOf(tenant: TenantName, table: string, match: Record<string, unknown> = {}): string {
  const rows = TENANTS[tenant].tables.find((entry) => entry.table === table)?.rows ?? [];
  const row = rows.find((candidate) => Object.entries(match).every(([key, value]) => candidate[key] === value));
  if (!row) throw new Error(`fixture ${tenant} has no matching ${table} row`);
  return row.id as string;
}

/** The origin that `call` sends its requests to. */
export const APP_ORIGIN = 'https://waggle.example.invalid';

export interface Harness {
  /** Runs as app_web, exactly like production. */
  db: Kysely<Database>;
  deps: Required<RouteDeps>;
  /** SQL as `migrator` in one tenant's RLS context, for arranging rows and checking effects. */
  sql: <T extends pg.QueryResultRow>(orgId: string, text: string, values?: unknown[]) => Promise<T[]>;
  close: () => Promise<void>;
}

/** A scratch database of its own, migrated and seeded with both tenants. Only for the `db` test project. */
export async function createHarness(): Promise<Harness> {
  const scratch = await createScratchDatabase(inject('templateDatabase'));
  const admin = new pg.Client({ connectionString: scratch.migratorUrl });
  const db = createDb(createAppWebPool({ connectionString: scratch.appWebUrl }));
  const run = async <T extends pg.QueryResultRow>(orgId: string, text: string, values: unknown[] = []): Promise<T[]> => {
    await admin.query('begin');
    try {
      await admin.query(`select set_config('app.org_id', $1, true)`, [orgId]);
      const { rows } = await admin.query<T>(text, values);
      await admin.query('commit');
      return rows;
    } catch (error) {
      await admin.query('rollback');
      throw error;
    }
  };
  const close = async () => {
    await db.destroy();
    await admin.end();
    await scratch.drop();
  };
  try {
    await admin.connect();
    for (const tenant of Object.values(TENANTS)) await seedTenant(admin, tenant);
  } catch (error) {
    await close();
    throw error;
  }
  return { db, deps: { db, authGuard: createStubAuthGuard(), appOrigin: APP_ORIGIN }, sql: run, close };
}

async function seedTenant(admin: pg.Client, tenant: TenantFixture): Promise<void> {
  await admin.query('begin'); // one transaction: some of the foreign keys and triggers are deferred
  await admin.query(`select set_config('app.org_id', $1, true)`, [tenant.org_id]);
  for (const { table, rows } of tenant.tables) {
    const target = table.split('.').map((part) => pg.escapeIdentifier(part)).join('.');
    for (const row of rows) {
      const columns = Object.keys(row);
      const names = columns.map((column) => pg.escapeIdentifier(column)).join(', ');
      const places = columns.map((_, i) => `$${i + 1}`).join(', ');
      await admin.query(`insert into ${target} (${names}) values (${places})`, Object.values(row));
    }
  }
  await admin.query('commit');
}

export interface Caller {
  tenant: TenantName;
  /** Null: signed in, but without any role in the organization. */
  role: Role | null;
  signedInSecondsAgo?: number;
}

const ORG_HEADER = 'x-waggle-org-id';
const ROLE_HEADER = 'x-test-role';
const TENANT_HEADER = 'x-test-tenant';
const AGE_HEADER = 'x-test-auth-age';

/** For handlers whose limit is not what the test is about. */
export const NO_LIMIT: RateLimitPort = { consume: async () => ({ allowed: true, retryAfterSec: 0 }) };

/** Follows the contract of L1's guard: static AuthGuardError copy, and a step-up measured from sign-in. */
export function createStubAuthGuard(): AuthGuardPort {
  const roles = new Map<string, string>();
  return {
    requireSession: async (request) => {
      const role = request.headers.get(ROLE_HEADER);
      if (role === null) throw new AuthGuardError('unauthorized', 'Sign in to continue.');
      const tenant = request.headers.get(TENANT_HEADER) as TenantName;
      const userId = idOf(tenant, 'auth.user');
      roles.set(`${userId}:${TENANTS[tenant].org_id}`, role);
      return { userId, authTimeUnix: Math.floor(Date.now() / 1000) - Number(request.headers.get(AGE_HEADER) ?? 0) };
    },
    requireRole: async ({ userId, orgId }, allowed) => {
      if (!allowed.some((role) => role === roles.get(`${userId}:${orgId}`))) {
        throw new AuthGuardError('forbidden', 'You do not have access to this.');
      }
    },
    assertOutreachAllowed: async () => {
      throw new AuthGuardError('forbidden', 'You do not have access to this.');
    },
    assertStepUp: (authTimeUnix, maxAgeSec, nowUnix) => {
      if (nowUnix - authTimeUnix > maxAgeSec) throw new AuthGuardError('step_up_required', 'Sign in again to continue.');
    },
  };
}

export interface CallOptions {
  caller?: Caller | null;
  /** The organization the request names. Defaults to the caller's own; null sends none. */
  orgId?: string | null;
  query?: Record<string, string>;
  body?: unknown;
  id?: string;
}

/** Calls a handler the way Next.js does and returns its status, headers and parsed JSON body. */
export async function call(
  handler: RouteHandler<{ id: string }> | RouteHandler<unknown>,
  { caller = { tenant: 'hive', role: 'owner' }, orgId, query = {}, body, id = '' }: CallOptions = {},
) {
  const headers = new Headers();
  if (caller) {
    headers.set(ROLE_HEADER, caller.role ?? 'none');
    headers.set(TENANT_HEADER, caller.tenant);
    headers.set(AGE_HEADER, String(caller.signedInSecondsAgo ?? 0));
    if (orgId !== null) headers.set(ORG_HEADER, orgId ?? TENANTS[caller.tenant].org_id);
  }
  if (body !== undefined) headers.set('content-type', 'application/json');
  const url = new URL('/api/test', APP_ORIGIN);
  Object.entries(query).forEach(([name, value]) => url.searchParams.set(name, value));
  const request = new Request(url, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
  const response = await (handler as RouteHandler<{ id: string }>)(request, { params: Promise.resolve({ id }) });
  const text = await response.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests assert on many response shapes
  return { status: response.status, headers: response.headers, body: (text === '' ? null : JSON.parse(text)) as any };
}
