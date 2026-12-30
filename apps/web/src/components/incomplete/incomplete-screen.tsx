import { STALL_THRESHOLD_DEFAULT_H } from '@waggle/contracts/constants';
import type { ReconciliationStrip as Strip } from '@waggle/metrics';
import { Banner, formatTimestamp, ReconciliationStrip } from '@waggle/ui';
import type { IncompletePageData } from './load';
import { PeopleTable } from './people-table';

interface IncompleteScreenProps {
  orgId: string;
  programId: string;
  timezone: string;
  data: IncompletePageData;
}

export function IncompleteScreen({ orgId, programId, timezone, data: { gate, strip, asOf, stages, buckets } }: IncompleteScreenProps) {
  return (
    <>
      <div className="people-strip">
        <ReconciliationStrip total={strip.total_accounts} levels={levelsOf(strip)} />
        <p className="wg-hint">
          Each account counts once, at the first level that applies. Our own records as of <span className="wg-mono">{formatTimestamp(asOf, timezone)}</span>.
        </p>
      </div>
      {gate.kind === 'aggregate_only' ? (
        <Banner><p>{gate.reason}</p></Banner>
      ) : (
        <PeopleTable orgId={orgId} programId={programId} timezone={timezone} stages={stages} buckets={buckets} canExport={gate.canExport} canRemind={gate.canRemind} />
      )}
    </>
  );
}

const BOUNDS: Partial<Record<Strip['levels'][number]['level'], string>> = {
  stalled: ` (>${STALL_THRESHOLD_DEFAULT_H}h)`,
  active: ` (<=${STALL_THRESHOLD_DEFAULT_H}h)`,
};

const levelsOf = (strip: Strip) => strip.levels.map(({ level, label, count, pct }, index) => ({ level: index + 1, label: `${label}${BOUNDS[level] ?? ''}`, count, pct }));
