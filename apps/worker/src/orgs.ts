import type { Database } from '@waggle/db';
import { type Kysely, sql } from 'kysely';

/** For ordinary work. Suspended organizations are left alone (V3 §5.1). */
export async function listActiveOrgIds(db: Kysely<Database>): Promise<string[]> {
  const { rows } = await sql<{ id: string }>`select id from public.list_active_org_ids() as id`.execute(db);
  return rows.map((row) => row.id);
}

/** For legal duties only, which a suspension does not lift: suspended organizations are included. */
export async function listComplianceOrgIds(db: Kysely<Database>): Promise<string[]> {
  const { rows } = await sql<{ id: string }>`select id from public.list_compliance_org_ids() as id`.execute(db);
  return rows.map((row) => row.id);
}
