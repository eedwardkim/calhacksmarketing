import type { ConnectorCapabilityManifest } from '@waggle/contracts/manifest';
import type { TenantTx } from '@waggle/db';
import { sql } from 'kysely';

type Capability = Extract<keyof ConnectorCapabilityManifest, `supports_${string}`>;

/** Core code asks what a connection can do, never which connector it is (V3 §2.4). */
export async function programSupports(
  trx: TenantTx,
  orgId: string,
  programId: string,
  capability: Capability,
  options: { includeOrgWide: boolean } = { includeOrgWide: false },
): Promise<boolean> {
  const row = await trx
    .selectFrom('connection')
    .select('id')
    .where('org_id', '=', orgId)
    .where('status', '=', 'active')
    // Compared as jsonb, like the published_form trigger: a cast would fail on a malformed manifest.
    .where(sql<boolean>`capability_manifest_json -> ${capability}::text = 'true'::jsonb`)
    .where((eb) => (options.includeOrgWide ? eb.or([eb('program_id', '=', programId), eb('program_id', 'is', null)]) : eb('program_id', '=', programId)))
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}
