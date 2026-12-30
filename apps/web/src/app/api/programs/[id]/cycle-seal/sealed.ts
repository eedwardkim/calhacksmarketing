import { IngestProvenanceSchema } from '@waggle/contracts/enums';
import type { ProvenanceFirewallPort } from '@waggle/contracts/ports';
import type { TenantTx } from '@waggle/db';
import { z } from 'zod';

// The sealed rows of a program, as the Learnings page and the export read them.

export type SealFirewall = Pick<ProvenanceFirewallPort, 'filterAiMcpRows'>;

/** Latest seal first. `total` also counts the rows that the firewall holds back. */
export async function loadSealedRollups(trx: TenantTx, orgId: string, programId: string, firewall: SealFirewall) {
  const rows = await trx
    .selectFrom('rollup_sealed')
    .select(['id', 'sealed_at', 'checksum_sha256', 'payload_json', 'provenance'])
    .where('org_id', '=', orgId)
    .where('program_id', '=', programId)
    .orderBy('sealed_at', 'desc')
    .orderBy('id')
    .execute();
  // A failure of the firewall has to reach the caller: rows it did not check must not be shown.
  return { total: rows.length, rollups: rows.length === 0 ? [] : firewall.filterAiMcpRows(rows) };
}

/** What a seal has to contain. A value of any other provenance makes the whole payload unreadable. */
export const SealedPayloadSchema = z.object({
  rows: z.array(
    z.object({
      metric_key: z.string().min(1),
      dimensions: z.record(z.string(), z.string().nullable()),
      value: z.number().nullable(),
      provenance: IngestProvenanceSchema,
    }),
  ),
});
export type SealedValue = z.infer<typeof SealedPayloadSchema>['rows'][number];
