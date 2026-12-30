import { IngestProvenanceSchema } from '@waggle/contracts/enums';
import type { ProvenanceFirewallPort } from '@waggle/contracts/ports';
import type { TenantTx } from '@waggle/db';
import { z } from 'zod';
import type { CycleSealData, SealedMetric } from '../../../../../components/learnings/cycle-seal';

export async function loadCycleSeal(
  trx: TenantTx, orgId: string, programId: string, firewall: Pick<ProvenanceFirewallPort, 'filterAiMcpRows'>,
): Promise<CycleSealData> {
  const rows = await trx
    .selectFrom('rollup_sealed')
    .select(['id', 'sealed_at', 'checksum_sha256', 'payload_json', 'provenance'])
    .where('org_id', '=', orgId)
    .where('program_id', '=', programId)
    .orderBy('sealed_at', 'desc')
    .orderBy('id')
    .execute();
  if (rows.length === 0) return { sealed: false, rollups: [] };
  // A failure of the firewall has to reach the page: rows it did not check must not be shown.
  const allowed = firewall.filterAiMcpRows(rows);
  return {
    sealed: true,
    rollups: allowed.map(({ id, sealed_at, checksum_sha256, payload_json, provenance }) => ({
      id, sealed_at: sealed_at.toISOString(), checksum_sha256, provenance, metrics: summarizePayload(payload_json),
    })),
  };
}

/** What a seal has to contain. A value of any other provenance makes the whole payload unreadable. */
const PayloadSchema = z.object({
  rows: z.array(
    z.object({
      metric_key: z.string().min(1),
      dimensions: z.record(z.string(), z.string().nullable()),
      value: z.number().nullable(),
      provenance: IngestProvenanceSchema,
    }),
  ),
});

/** How many values there are per metric and by what they are broken down, in the order of the payload. */
export function summarizePayload(payload: unknown): SealedMetric[] | null {
  const parsed = PayloadSchema.safeParse(payload);
  if (!parsed.success) return null;
  const metrics = new Map<string, SealedMetric>();
  for (const { metric_key, dimensions, value } of parsed.data.rows) {
    const metric = metrics.get(metric_key) ?? { metric_key, dimensions: [], values: 0, withheld: 0 };
    metrics.set(metric_key, metric);
    metric.values += 1;
    if (value === null) metric.withheld += 1;
    for (const name of Object.keys(dimensions)) if (!metric.dimensions.includes(name)) metric.dimensions.push(name);
  }
  return [...metrics.values()];
}
