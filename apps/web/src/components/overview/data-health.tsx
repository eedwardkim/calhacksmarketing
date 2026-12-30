import { KILL_SWITCH_SLA_S, RECON_HIDE_PCT, RECON_WARN_PCT, SNAPSHOT_WARN_STALE_S } from '@waggle/contracts/constants';
import type { OverviewReconciliation } from '@waggle/contracts/domain';
import type { OverviewDto } from '@waggle/contracts/dtos';
import { Banner, Facts, formatCount, formatRatio, formatTimestamp, Section, Status, type StatusTone, Unavailable } from '@waggle/ui';
import type { ReactNode } from 'react';
import { WITHHELD } from './withheld';

const STATUS: Record<OverviewReconciliation['status'], { tone: StatusTone; text: string }> = {
  ok: { tone: 'measured', text: `The gap is at most ${RECON_WARN_PCT}%` },
  warn: { tone: 'stale', text: `The gap is above ${RECON_WARN_PCT}%` },
  hide: { tone: 'error', text: `The gap is above ${RECON_HIDE_PCT}%. Do not compare sources until it is resolved` },
  unavailable: { tone: 'unavailable', text: 'The origin has not reported daily totals yet' },
};
const WORKER_SILENT = 'The worker has not reported yet';
const STALE_MINUTES = SNAPSHOT_WARN_STALE_S / 60;

export function DataHealth({ health, timezone }: { health: OverviewDto['data_health']; timezone: string }) {
  const { reconciliation, default_partition_rows: strayRows, registry_snapshot_age_s: age, unknown_new_refs: unknown } = health;
  const waiting = age === null || strayRows === null;
  return (
    <Section title="Data Health">
      {strayRows !== null && strayRows > 0 ? (
        <Banner tone="error" live>
          <p>
            Rows in the default partition: {formatCount(strayRows)}. Their month has no partition of its own. Ask an operator to create it and to move the rows.
          </p>
        </Banner>
      ) : null}

      <h3>Reconciliation with the origin</h3>
      <Reconciliation result={reconciliation} />

      <h3>Links and storage</h3>
      <Facts
        items={[
          ['Hits on unknown refs (unknown_new)', orReason(unknown, 'Not reported', formatCount)],
          ['Registry snapshot age', orReason(age, WORKER_SILENT, (seconds) => <SnapshotAge seconds={seconds} />)],
          ['Rows in the default partition', orReason(strayRows, WORKER_SILENT, formatCount)],
          ['linkedin_api data expires', orReason(health.platform_data_expires_at, 'No linkedin_api data is in use', (at) => formatTimestamp(at, timezone))],
        ]}
      />
      <p className="wg-secondary insights-note">
        A new link counts as unknown until the registry snapshot contains it. The snapshot is stale after {STALE_MINUTES} minutes. A retired link has to stop
        within {KILL_SWITCH_SLA_S} seconds.
        {waiting ? ' A dash for the snapshot or the partition means that the worker has not reported yet.' : null}
      </p>
    </Section>
  );
}

/** The worst funnel stage. A small group keeps its coarse status, because lost data still has to show. */
function Reconciliation({ result }: { result: OverviewReconciliation }) {
  const { tone, text } = STATUS[result.status];
  const reason = result.suppressed ? WITHHELD.small_sample : STATUS.unavailable.text;
  return (
    <>
      <Facts
        items={[
          ['Status', <Status key="status" tone={tone}>{text}</Status>],
          ['Active at the origin', orReason(result.origin_active, reason, formatCount)],
          ['Active here', orReason(result.core_active, reason, formatCount)],
          ['Gap', orReason(result.delta_pct, reason, (percent) => formatRatio(percent / 100))],
        ]}
      />
      {result.suppressed ? <p className="wg-secondary insights-note">{WITHHELD.small_sample}. Only the status is shown.</p> : null}
    </>
  );
}

function SnapshotAge({ seconds }: { seconds: number }) {
  const stale = seconds > SNAPSHOT_WARN_STALE_S;
  return <Status tone={stale ? 'stale' : 'measured'}>{`${formatCount(Math.floor(seconds / 60))} min, ${stale ? 'stale' : 'fresh'}`}</Status>;
}

function orReason<T>(value: T | null, reason: string, show: (value: T) => ReactNode): ReactNode {
  return value === null ? <Unavailable reason={reason} /> : show(value);
}
