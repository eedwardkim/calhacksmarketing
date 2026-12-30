import type { OverviewDto } from '@waggle/contracts/dtos';
import { Facts, formatCents, formatCount, formatTimestamp, Section, Status, Unavailable } from '@waggle/ui';
import type { ReactNode } from 'react';
import { clickSummary } from '../shared/click-label';
import { ProvenanceNote } from '../shared/provenance';

interface NowProps {
  headline: string;
  now: OverviewDto['now'];
  /** Of the whole program, with shared overhead that belongs to no source. */
  cost: OverviewDto['cost'];
  /** Null while the program has no goal to count. */
  goalLabel: string | null;
  timezone: string;
}

export function Now({ headline, now, cost, goalLabel, timezone }: NowProps) {
  const missing = goalLabel === null ? 'No goal is chosen' : 'Not shown, because the group is too small';
  return (
    <Section title="Now">
      <p className="insights-headline">{headline}</p>
      <Facts
        large
        items={[
          ['Clicks', clickSummary(now)],
          [
            goalLabel === null ? 'Goal conversions' : `Goal conversions: ${goalLabel}`,
            now.goal_conversions === null ? <Unavailable reason={missing} /> : formatCount(now.goal_conversions),
          ],
          ['Program cost, loaded', programCost(cost)],
          ['Last event', now.last_event_at === null ? <Unavailable reason="No event has arrived yet" /> : formatTimestamp(now.last_event_at, timezone)],
        ]}
      />
      {cost.status === 'uncosted' ? null : <p className="wg-hint">Cash {formatCents(cost.cash_cents, cost.currency)}. The program cost includes shared overhead, which no source carries.</p>}
      <ProvenanceNote of={[now.provenance]} />
    </Section>
  );
}

function programCost(cost: OverviewDto['cost']): ReactNode {
  if (cost.status === 'uncosted') return <Unavailable reason="No cost recorded" />;
  return (
    <>
      {formatCents(cost.loaded_cents, cost.currency)}
      {cost.status === 'preset' ? <> <Status tone="estimated">Preset</Status></> : null}
      {cost.partial_cost || cost.actual_partial ? <> <Status tone="stale">Partial</Status></> : null}
    </>
  );
}
