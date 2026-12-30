import { readStoredManifest } from '@waggle/connector-sdk';
import type { ConnectorCapabilityManifest } from '@waggle/contracts/manifest';
import type { TenantTx } from '@waggle/db';

type Capability = Extract<keyof ConnectorCapabilityManifest, `supports_${string}`>;

/** Core code asks what a connection can do, never which connector it is (V3 §2.4). A damaged manifest can do nothing. */
export async function programSupports(
  trx: TenantTx,
  orgId: string,
  programId: string,
  capability: Capability,
  options: { includeOrgWide: boolean } = { includeOrgWide: false },
): Promise<boolean> {
  // All of them: a damaged manifest must not hide the connection next to it.
  const rows = await trx
    .selectFrom('connection')
    .select('capability_manifest_json')
    .where('org_id', '=', orgId)
    .where('status', '=', 'active')
    .where((eb) => (options.includeOrgWide ? eb.or([eb('program_id', '=', programId), eb('program_id', 'is', null)]) : eb('program_id', '=', programId)))
    .execute();
  return rows.some((row) => {
    const stored = readStoredManifest(row.capability_manifest_json);
    return stored.valid && stored.manifest[capability];
  });
}
