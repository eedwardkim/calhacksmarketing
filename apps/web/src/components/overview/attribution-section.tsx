import { CREDIT_TOTAL_MICROS } from '@waggle/contracts/constants';
import type { AttributionSummaryRow } from '@waggle/contracts/dtos';
import { Banner, formatCount, formatTimestamp, Section, Status, Table, Unavailable } from '@waggle/ui';
import type { RunStatus } from '../../app/api/views/_lib/program';
import { ProvenanceNote } from '../shared/provenance';
import { WITHHELD_NOTE } from './withheld';

interface AttributionSectionProps {
  rows: readonly AttributionSummaryRow[];
  windowDays: number;
  timezone: string;
  run: RunStatus | null;
  /** Why there is no credit at all, or null when a run has assigned some. */
  missing: 'no_goal' | 'no_run' | null;
}

const MISSING = {
  no_goal: { reason: 'No goal is chosen', note: 'Choose a goal to see its credit.' },
  no_run: { reason: 'No attribution run yet', note: 'No attribution run yet. Credit appears here after the first one.' },
};

export function AttributionSection({ rows, windowDays, timezone, run, missing }: AttributionSectionProps) {
  const reason = missing === null ? 'Not shown, because the group is too small' : MISSING[missing].reason;
  const credit = (micros: number | null) => (micros === null ? <Unavailable reason={reason} /> : formatCount(micros / CREDIT_TOTAL_MICROS));
  return (
    <Section title="Attribution">
      {missing === null && run?.isStale ? (
        <Banner tone="stale">
          <p>
            This credit is out of date: conversions or touches have changed since the run, so it need not match the counts above. Unless the cycle is sealed,
            a new run can be started on the Links page.
          </p>
        </Banner>
      ) : null}
      <p className="wg-secondary insights-note">
        First touch and last touch answer different questions. Neither view is the ranking.
        {missing === null ? ` Credit is in whole conversions, for touches up to ${windowDays} days before the conversion.` : null}
        {missing === null && run ? ` It comes from the attribution run of ${formatTimestamp(run.asOf, timezone)}.` : null}
      </p>
      <Table
        label="Credit by source, first touch and last touch"
        columns={[
          { key: 'source', label: 'Source' },
          { key: 'first', label: 'First touch', numeric: true },
          { key: 'last', label: 'Last touch', numeric: true },
          { key: 'notes', label: 'Notes' },
        ]}
      >
        {rows.map((row) => (
          <tr key={row.source_bucket_id ?? row.credit_kind}>
            <th scope="row">{row.label}</th>
            <td data-numeric>{credit(row.first_touch_credit_micros)}</td>
            <td data-numeric>{credit(row.last_touch_credit_micros)}</td>
            <td>
              <span className="wg-actions">
                {row.model_sensitive ? <Status tone="model-sensitive">Model-sensitive</Status> : null}
                {row.mixed_integrity ? <span className="wg-secondary">Mixed integrity</span> : null}
              </span>
            </td>
          </tr>
        ))}
      </Table>
      <div className="wg-secondary insights-note">
        <p>{missing === null ? WITHHELD_NOTE : MISSING[missing].note}</p>
        <p>Unattributed is what remains: conversions without a tracked touch in that time.</p>
        {rows.some((row) => row.model_sensitive) ? <p>Model-sensitive: the result depends on which touch gets the credit.</p> : null}
        {rows.some((row) => row.mixed_integrity) ? <p>Mixed integrity: signed and unsigned links both contributed to this row.</p> : null}
      </div>
      <ProvenanceNote of={rows.map(({ provenance }) => provenance)} />
    </Section>
  );
}
