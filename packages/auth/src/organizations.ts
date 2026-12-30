import type { Role } from '@waggle/contracts';
import type { Database } from '@waggle/db';
import { type Kysely, sql } from 'kysely';

export interface UserOrganization {
  orgId: string;
  orgSlug: string;
  role: Role;
}

/** The active organizations a user belongs to. Runs before a tenant context exists, through a narrow resolver. */
export async function listUserOrganizations(db: Kysely<Database>, userId: string): Promise<UserOrganization[]> {
  const { rows } = await sql<{ org_id: string; org_slug: string; role: Role }>`
    select org_id, org_slug, role from public.list_user_memberships(${userId}::uuid)`.execute(db);
  return rows.map((row) => ({ orgId: row.org_id, orgSlug: row.org_slug, role: row.role }));
}
