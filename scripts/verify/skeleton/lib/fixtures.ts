import { readFileSync } from 'node:fs';
import pg from 'pg';

const GOLDEN = new URL('../../../../infra/fixtures/golden/', import.meta.url);

export interface TenantFixture {
  fixture: string;
  org_id: string;
  preset: { incomplete_nav_label?: string };
  tables: { table: string; rows: Record<string, unknown>[] }[];
}

export const readGolden = <T>(name: string): T => JSON.parse(readFileSync(new URL(`${name}.json`, GOLDEN), 'utf8')) as T;
export const readGoldenText = (name: string): string => readFileSync(new URL(`${name}.json`, GOLDEN), 'utf8');

export const tenants = {
  hive: readGolden<TenantFixture>('org_hive_demo'),
  nonHive: readGolden<TenantFixture>('org_non_hive'),
  collision: readGolden<TenantFixture>('org_collision_b'),
};

export function rowsOf(tenant: TenantFixture, table: string): Record<string, unknown>[] {
  return tenant.tables.find((entry) => entry.table === table)?.rows ?? [];
}

export function idOf(tenant: TenantFixture, table: string, match: Record<string, unknown> = {}): string {
  const row = rowsOf(tenant, table).find((candidate) => Object.entries(match).every(([key, value]) => candidate[key] === value));
  if (!row) throw new Error(`${tenant.fixture} has no matching ${table} row`);
  return row.id as string;
}

/** Inserts a fixture as `migrator`, under the tenant's own RLS context like any other writer. */
export async function seedTenantFixture(migratorUrl: string, tenant: TenantFixture): Promise<void> {
  const client = new pg.Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('app.org_id', $1, true)`, [tenant.org_id]);
    for (const { table, rows } of tenant.tables) {
      const target = table.split('.').map((part) => pg.escapeIdentifier(part)).join('.');
      for (const row of rows) {
        const columns = Object.keys(row);
        await client.query(
          `insert into ${target} (${columns.map((c) => pg.escapeIdentifier(c)).join(', ')}) values (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
          Object.values(row),
        );
      }
    }
    await client.query('commit');
  } finally {
    await client.end();
  }
}
