import type { ProgramState } from '@waggle/contracts/enums';
import { withTenantTx } from '@waggle/db';
import { sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { expect, vi } from 'vitest';
import { type Harness, idOf, type TenantName, TENANTS } from '../programs/_shared/testing';

// Test support for the link routes. No route imports it.

export const ORIGIN = 'https://origin.example.invalid';
/** The only approved path prefix of each tenant's destination; it is also its landing page. */
export const PREFIX: Record<TenantName, string> = { hive: '/apply', nonHive: '/tickets' };
const TENANT_NAMES = Object.keys(TENANTS) as TenantName[];
export const EACH_TENANT = TENANT_NAMES.map((tenant) => ({ tenant }));
export const otherTenant = (tenant: TenantName) => TENANT_NAMES.find((name) => name !== tenant) as TenantName;

/** A valid request for a wrapped link on the tenant's own host. */
export function linkBody(tenant: TenantName, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    program_id: idOf(tenant, 'program'),
    source_bucket_id: idOf(tenant, 'source_bucket'),
    label: 'Synthetic link',
    destination_id: idOf(tenant, 'destination'),
    published_form: 'wrapped',
    host_id: idOf(tenant, 'host'),
    schedule_json: { open: target(tenant) },
    ...overrides,
  };
}

export const target = (tenant: TenantName, path = PREFIX[tenant]) => ({ destination_id: idOf(tenant, 'destination'), path_override: path });

const LINK_TABLES = ['placement_ref', 'short_binding', 'link_version', 'utm_match_rule', 'touch', 'audit_log'] as const;
export type Snapshot = Record<(typeof LINK_TABLES)[number], string[]>;

/** Every row a link request could write or damage, as text, so that two snapshots compare byte for byte. */
export async function snapshot(harness: Harness, tenant: TenantName): Promise<Snapshot> {
  const result = {} as Snapshot;
  for (const table of LINK_TABLES) {
    const rows = await harness.sql<{ row: string }>(TENANTS[tenant].org_id, `select t::text as row from ${table} t order by id`);
    result[table] = rows.map(({ row }) => row);
  }
  return result;
}

export interface Version {
  version: number;
  destination_url: string;
  angle_tag_key: string | null;
  from: string;
  to: string | null;
}

export function history(harness: Harness, tenant: TenantName, linkId: string): Promise<Version[]> {
  return harness.sql<Version & Record<string, unknown>>(
    TENANTS[tenant].org_id,
    `select version, destination_url, angle_tag_key, effective_from::text as "from", effective_to::text as "to"
     from link_version where placement_ref_id = $1 order by version`,
    [linkId],
  );
}

/** Versions count up from 1, each ends exactly where the next begins, and only the last can be open. */
export function expectConsistent(versions: Version[], { length, open }: { length: number; open: boolean }): void {
  expect(versions.map(({ version }) => version)).toEqual(Array.from({ length }, (_, i) => i + 1));
  expect(versions.slice(0, -1).map(({ to }) => to)).toEqual(versions.slice(1).map(({ from }) => from));
  expect(versions.filter(({ to }) => to === null)).toHaveLength(open ? 1 : 0);
}

export interface StoredBinding extends Record<string, unknown> {
  host_id: string;
  code: string;
  code_kind: string;
  status: string;
  version: number;
  schedule_json: Record<ProgramState, { destination_id: string; path_override: string | null }>;
}

export const bindingsOf = (harness: Harness, tenant: TenantName, linkId: string) =>
  harness.sql<StoredBinding>(
    TENANTS[tenant].org_id,
    'select host_id, code, code_kind, status, version, schedule_json from short_binding where placement_ref_id = $1 order by id',
    [linkId],
  );

export async function addDestination(
  harness: Harness,
  tenant: TenantName,
  { status = 'active', prefixes = ['/other'], arrival = null }: { status?: string; prefixes?: string[]; arrival?: string | null } = {},
): Promise<string> {
  const id = uuidv7();
  await harness.sql(
    TENANTS[tenant].org_id,
    `insert into destination (org_id, id, name, base_url, allowed_path_prefixes, is_conversion_endpoint, landing_url_pattern, approved_by, status, arrival_url_pattern)
     values ($1, $2, 'Second origin', 'https://second.example.invalid', $3, false, $4, $5, $6, $7)`,
    [TENANTS[tenant].org_id, id, prefixes, `https://second.example.invalid${prefixes[0]}`, idOf(tenant, 'auth.user'), status, arrival],
  );
  return id;
}

/** `shared` belongs to the platform, so every tenant can use it. */
export async function addHost(harness: Harness, tenant: TenantName, { status = 'active', shared = false } = {}): Promise<string> {
  const id = uuidv7();
  const { org_id } = TENANTS[tenant];
  await harness.sql(org_id, 'insert into host (id, org_id, hostname, is_shared, status) values ($1, $2, $3, $4, $5)', [
    id, shared ? null : org_id, `h${id}.example.invalid`, shared, status,
  ]);
  return id;
}

/** Makes every insert into `table` fail while `run` is executing. */
export async function whileInsertsFail<T>(harness: Harness, tenant: TenantName, table: string, run: () => Promise<T>): Promise<T> {
  const { org_id } = TENANTS[tenant];
  await harness.sql(org_id, `
    create function refuse_insert() returns trigger language plpgsql as $$ begin raise exception 'synthetic failure'; end $$;
    create trigger refuse_insert before insert on ${table} for each row execute function refuse_insert()`);
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    return await run();
  } finally {
    log.mockRestore();
    await harness.sql(org_id, 'drop function refuse_insert() cascade');
  }
}

/**
 * Sends the requests while another transaction holds a row that all of them need, and lets go once every
 * one of them waits for a lock. They really overlap, instead of happening to run one after the other.
 */
export async function overlapping<T>(
  harness: Harness, tenant: TenantName, row: { table: string; id: string }, requests: (() => Promise<T>)[],
): Promise<T[]> {
  const { org_id } = TENANTS[tenant];
  const pending: Promise<T>[] = [];
  await withTenantTx(harness.db, org_id, async (trx) => {
    await sql`select 1 from ${sql.table(row.table)} where id = ${row.id} for update`.execute(trx);
    pending.push(...requests.map((send) => send()));
    await untilWaiting(harness, tenant, requests.length);
  });
  return Promise.all(pending);
}

/** Returns once exactly that many transactions wait for a lock. */
export function untilWaiting(harness: Harness, tenant: TenantName, count: number): Promise<void> {
  return vi.waitFor(async () => {
    const [waiting] = await harness.sql<{ n: number }>(TENANTS[tenant].org_id, `
      select count(distinct l.pid)::int as n from pg_locks l join pg_stat_activity a using (pid)
      where not l.granted and a.datname = current_database()`);
    expect(waiting?.n).toBe(count);
  }, { timeout: 10_000, interval: 25 });
}
