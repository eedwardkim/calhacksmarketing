import { createHash } from 'node:crypto';
import type { SealedInput, SealedRollupPayload } from '@waggle/contracts/domain';
import { INGEST_PROVENANCES, type IngestProvenance, type Provenance } from '@waggle/contracts/enums';
import type { ProvenanceFirewallPort } from '@waggle/contracts/ports';
import canonicalize from 'canonicalize';
import { GovernanceError, ProvenanceTaintError } from './errors';

// V3 §8 #4. The CHECK on rollup_sealed sees one label per row. An aggregate that was derived from restricted
// data and then labelled first_party passes it, so everything here looks at the lineage and not at the label.

const RESTRICTED = 'linkedin_api' satisfies Provenance;
/** Also inside a joined or serialized list, which is how SQL aggregates tend to carry a lineage. */
const RESTRICTED_LABEL = /(?<![a-z0-9_])linkedin_api(?![a-z0-9_])/i;
/** A row larger than this is refused rather than searched in part. */
const MAX_NODES = 100_000;

/** The least direct source names a payload, so that nothing is presented as better than it is. */
const LEAST_DIRECT_FIRST: readonly IngestProvenance[] = ['client_supplied', 'origin_measured', 'edge_measured', 'first_party'];

/** Lineage checks over caller-supplied rows (V3 §8 #4), nothing to inject. */
export type ProvenanceFirewallPortDeps = Readonly<Record<string, never>>;

export function createProvenanceFirewallPort(_deps: ProvenanceFirewallPortDeps = {}): ProvenanceFirewallPort {
  return {
    assertNoLinkedinTaint(inputProvenances) {
      for (const provenance of inputProvenances) if (provenance === RESTRICTED) throw new ProvenanceTaintError();
    },
    filterAiMcpRows: (rows) => rows.filter((row) => !isTainted(row)),
    buildSealedRollup,
  };
}

/**
 * Whether the restricted label occurs anywhere in a value: as its provenance, in a list of sources, or inside
 * a nested or serialized body. The names of such fields differ between tables, so none is relied on.
 */
export function isTainted(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  let visited = 0;
  while (pending.length > 0) {
    if (++visited > MAX_NODES) return true;
    const current = pending.pop();
    if (typeof current === 'string') {
      if (RESTRICTED_LABEL.test(current)) return true;
    } else if (typeof current === 'object' && current !== null && !seen.has(current)) {
      seen.add(current);
      const entries = current instanceof Map || current instanceof Set ? current.entries() : Object.entries(current);
      for (const [name, entry] of entries) pending.push(name, entry);
    }
  }
  return false;
}

/** Sorted and reduced to the known fields, so that the same numbers always give the same checksum. */
function buildSealedRollup(inputs: SealedInput[]): SealedRollupPayload {
  // Every input is checked before anything is built: one tainted value spoils the whole rollup.
  if (inputs.some(isTainted)) throw new ProvenanceTaintError();
  const [first] = inputs;
  if (!first) throw new GovernanceError('seal_empty');

  const byKey = new Map(inputs.map((input) => [rowKey(input), sealedRow(input, first.program_id)]));
  if (byKey.size !== inputs.length) throw new GovernanceError('seal_invalid_input');
  const rows = [...byKey].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row);
  const provenance = LEAST_DIRECT_FIRST.find((candidate) => rows.some((row) => row.provenance === candidate)) ?? 'client_supplied';
  const content = { program_id: first.program_id, provenance, rows };
  return { ...content, checksum_sha256: sealedRollupChecksum(content) };
}

function sealedRow(input: SealedInput, programId: string): SealedRollupPayload['rows'][number] {
  const { program_id, metric_key, dimensions, value, provenance } = input;
  if (program_id !== programId || metric_key === '' || (value !== null && !Number.isFinite(value))) throw new GovernanceError('seal_invalid_input');
  if (!isSealable(provenance)) throw new GovernanceError('seal_unsealable_provenance');
  return { program_id, metric_key, dimensions: { ...dimensions }, value, provenance };
}

export function isSealable(provenance: Provenance): provenance is IngestProvenance {
  return (INGEST_PROVENANCES as readonly Provenance[]).includes(provenance);
}

const rowKey = ({ metric_key, dimensions }: SealedInput) => canonical([metric_key, dimensions]);

/** SHA-256 of the canonical JSON (RFC 8785) of everything but the checksum itself. */
export function sealedRollupChecksum({ program_id, provenance, rows }: Omit<SealedRollupPayload, 'checksum_sha256'>): string {
  return createHash('sha256').update(canonical({ program_id, provenance, rows }), 'utf8').digest('hex');
}

function canonical(value: unknown): string {
  const text = canonicalize(value);
  if (text === undefined) throw new GovernanceError('seal_invalid_input');
  return text;
}
