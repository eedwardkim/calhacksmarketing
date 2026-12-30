import type { OverviewDto } from '@waggle/contracts/dtos';
import { Banner, type SelectOption } from '@waggle/ui';
import type { RunStatus } from '../../app/api/views/_lib/program';
import { AttributionSection } from './attribution-section';
import { Contacts, type ContactSummary, Partners } from './audience';
import { DataHealth } from './data-health';
import { FunnelSection } from './funnel-section';
import { GoalForm } from './goal-form';
import { Now } from './now';

export interface OverviewData {
  overview: OverviewDto;
  goals: SelectOption[];
  /** The address named a goal that this program does not have, or does not show. */
  unknownGoal: boolean;
  /** Null before the first attribution run. */
  run: RunStatus | null;
  /** Null while the organization has none. */
  contacts: ContactSummary | null;
  partners: number | null;
}

export function OverviewScreen({ data, orgParam }: { data: OverviewData; orgParam: string | null }) {
  const { overview, goals, unknownGoal, run, contacts, partners } = data;
  const goal = goals.find(({ value }) => value === overview.goal_stage_key) ?? null;
  return (
    <>
      <GoalForm orgParam={orgParam} goals={goals} current={overview.goal_stage_key} />
      {unknownGoal ? (
        <Banner tone="stale"><p>This program has no such goal. You see {goal ? `its primary goal, ${goal.label}` : 'the page without a goal'}.</p></Banner>
      ) : null}
      <Now headline={overview.headline} now={overview.now} cost={overview.cost} goalLabel={goal?.label ?? null} timezone={overview.timezone} />
      <FunnelSection steps={overview.funnel} />
      <AttributionSection
        rows={overview.attribution} windowDays={overview.window_days} timezone={overview.timezone} run={run}
        missing={goal === null ? 'no_goal' : run ? null : 'no_run'}
      />
      <DataHealth health={overview.data_health} timezone={overview.timezone} />
      {contacts ? <Contacts contacts={contacts} /> : null}
      {partners === null ? null : <Partners count={partners} />}
    </>
  );
}
