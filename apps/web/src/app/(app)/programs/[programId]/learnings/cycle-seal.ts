import type { TenantTx } from '@waggle/db';
import type { CycleSealData, SealedMetric } from '../../../../../components/learnings/cycle-seal';
import { loadSealedRollups, SealedPayloadSchema, type SealFirewall } from '../../../../api/programs/[id]/cycle-seal/sealed';

export async function loadCycleSeal(trx: TenantTx, orgId: string, programId: string, firewall: SealFirewall): Promise<CycleSealData> {
  const { total, rollups } = await loadSealedRollups(trx, orgId, programId, firewall);
  return {
    sealed: total > 0,
    rollups: rollups.map(({ id, sealed_at, checksum_sha256, payload_json, provenance }) => ({
      id, sealed_at: sealed_at.toISOString(), checksum_sha256, provenance, metrics: summarizePayload(payload_json),
    })),
  };
}

/** How many values there are per metric and by what they are broken down, in the order of the payload. */
export function summarizePayload(payload: unknown): SealedMetric[] | null {
  const parsed = SealedPayloadSchema.safeParse(payload);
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
