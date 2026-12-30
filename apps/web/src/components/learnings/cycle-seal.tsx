import type { IngestProvenance } from '@waggle/contracts/enums';
import { Banner, Empty, Facts, formatCount, formatTimestamp, Section, Table } from '@waggle/ui';
import { SealExport } from './seal-export';

export interface SealedMetric {
  metric_key: string;
  dimensions: string[];
  values: number;
  /** Values that were left out before sealing, because the group was small. */
  withheld: number;
}

export interface SealedRollup {
  id: string;
  sealed_at: string;
  checksum_sha256: string;
  provenance: IngestProvenance;
  /** Null when the payload does not have the shape of a sealed rollup. */
  metrics: SealedMetric[] | null;
}

export interface CycleSealData {
  /** Whether any sealed row exists, including those that must not be shown. */
  sealed: boolean;
  rollups: SealedRollup[];
}

export interface CycleSealProps {
  orgId: string;
  programId: string;
  data: CycleSealData;
  programSealedAt: string | null;
  timezone: string;
}

/** The export refuses the same cases, because a file must not leave out a seal without saying so. */
function whyNoExport({ sealed, rollups }: CycleSealData): string | null {
  if (!sealed) return 'Not available until this cycle is sealed.';
  return rollups.length === 0 || rollups.some(({ metrics }) => metrics === null) ? 'Not available, because the sealed rows cannot be shown.' : null;
}

export function CycleSeal({ orgId, programId, data, programSealedAt, timezone }: CycleSealProps) {
  const { sealed, rollups } = data;
  return (
    <Section title="Cycle Seal">
      {sealed ? null : <Empty>This cycle has not been sealed yet.</Empty>}
      {!sealed && programSealedAt !== null ? (
        <Banner tone="error">
          <p>The program is marked as sealed on {formatTimestamp(programSealedAt, timezone)}, but it has no sealed rows. Ask an operator to check it.</p>
        </Banner>
      ) : null}
      {sealed && programSealedAt !== null ? <Facts items={[['Program sealed at', formatTimestamp(programSealedAt, timezone)]]} /> : null}
      {sealed && rollups.length === 0 ? <Banner><p>The sealed rows come from a source that must not be shown here.</p></Banner> : null}
      {rollups.map((rollup) => <Rollup key={rollup.id} rollup={rollup} timezone={timezone} />)}

      <SealExport orgId={orgId} programId={programId} unavailable={whyNoExport(data)} />
    </Section>
  );
}

function Rollup({ rollup, timezone }: { rollup: SealedRollup; timezone: string }) {
  const sealedAt = formatTimestamp(rollup.sealed_at, timezone);
  return (
    <div className="insights-group">
      <h3>Sealed on {sealedAt}</h3>
      <Facts
        items={[
          ['Sealed at', sealedAt],
          ['Checksum (SHA-256)', <span key="checksum" className="wg-mono wg-break">{rollup.checksum_sha256}</span>],
          ['Provenance', <span key="provenance" className="wg-mono">{rollup.provenance}</span>],
        ]}
      />
      {rollup.metrics === null ? (
        <Banner tone="error"><p>The contents of this seal cannot be read.</p></Banner>
      ) : (
        <Contents label={`Contents of the seal of ${sealedAt}`} metrics={rollup.metrics} />
      )}
    </div>
  );
}

function Contents({ label, metrics }: { label: string; metrics: readonly SealedMetric[] }) {
  if (metrics.length === 0) return <Empty>This seal contains no values.</Empty>;
  return (
    <Table
      label={label}
      columns={[
        { key: 'metric', label: 'Metric' },
        { key: 'dimensions', label: 'Broken down by' },
        { key: 'values', label: 'Values', numeric: true },
        { key: 'withheld', label: 'Withheld (small groups)', numeric: true },
      ]}
    >
      {metrics.map((metric) => (
        <tr key={metric.metric_key}>
          <th scope="row">{metric.metric_key}</th>
          <td>{metric.dimensions.join(', ') || 'Nothing, a single value'}</td>
          <td data-numeric>{formatCount(metric.values)}</td>
          <td data-numeric>{formatCount(metric.withheld)}</td>
        </tr>
      ))}
    </Table>
  );
}
