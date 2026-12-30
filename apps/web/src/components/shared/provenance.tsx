import { PROVENANCES, type Provenance } from '@waggle/contracts/enums';
import { Status, type StatusTone } from '@waggle/ui';

export const PROVENANCE_LABELS: Readonly<Record<Provenance, string>> = {
  first_party: 'Own records',
  edge_measured: 'Measured at the edge',
  origin_measured: 'Measured at the origin',
  platform_reported: 'Reported by a platform',
  client_supplied: 'Supplied by your team',
  linkedin_api: 'LinkedIn API',
  estimated: 'Estimate',
};

const TONES: Readonly<Record<Provenance, StatusTone>> = {
  first_party: 'measured',
  edge_measured: 'measured',
  origin_measured: 'measured',
  // Somebody else counted these, so they are neither our measurement nor our estimate.
  platform_reported: 'unavailable',
  client_supplied: 'unavailable',
  linkedin_api: 'unavailable',
  estimated: 'estimated',
};

/** Where the numbers of a section come from (V3 §1). Pass the lists of all its rows. */
export function ProvenanceNote({ of }: { of: readonly (readonly Provenance[])[] }) {
  const all = new Set(of.flat());
  if (all.size === 0) return null;
  return (
    <p className="app-provenance">
      <span className="wg-sr">Where these numbers come from: </span>
      {PROVENANCES.filter((provenance) => all.has(provenance)).map((provenance) => (
        <Status key={provenance} tone={TONES[provenance]}>{PROVENANCE_LABELS[provenance]}</Status>
      ))}
    </p>
  );
}
