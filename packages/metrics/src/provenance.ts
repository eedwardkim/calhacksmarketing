import type { Provenance, ProvenanceFirewallPort, SealedInput, SuppressedTable } from '@waggle/contracts';

/** A sealed value names one class. The least direct source decides, so nothing is presented as better than it is. */
const LEAST_DIRECT_FIRST: readonly Provenance[] = [
  'estimated',
  'platform_reported',
  'linkedin_api',
  'client_supplied',
  'origin_measured',
  'edge_measured',
  'first_party',
];

/** The firewall sees every row first, hidden ones and the total included, so tainted data yields nothing at all. */
export function collectSealedInputs(input: {
  program_id: string;
  table: SuppressedTable;
  assertNoLinkedinTaint: ProvenanceFirewallPort['assertNoLinkedinTaint'];
}): SealedInput[] {
  const { program_id, table, assertNoLinkedinTaint } = input;
  assertNoLinkedinTaint([...table.rows, ...(table.total ? [table.total] : [])].flatMap((row) => row.provenance));

  return table.rows.flatMap((row) => {
    const provenance = leastDirect(row.provenance);
    return table.metric_keys.map((metric_key) => ({
      program_id,
      metric_key,
      dimensions: { [table.dimension]: row.row_key },
      value: row.metrics[metric_key] ?? null,
      provenance,
    }));
  });
}

function leastDirect(provenances: readonly Provenance[]): Provenance {
  const found = LEAST_DIRECT_FIRST.find((candidate) => provenances.includes(candidate));
  if (!found) throw new RangeError('a row without provenance cannot be sealed');
  return found;
}
