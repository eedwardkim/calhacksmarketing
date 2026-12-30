import { withTenantTx } from '@waggle/db';
import { Banner } from '@waggle/ui';
import type { Metadata } from 'next';
import { hasLaborRate, loadLinkTargets, loadTable } from '@/components/links/load';
import { LinksScreen } from '@/components/links/links-screen';
import { buildTableView, groupsOf } from '@/components/links/model';
import { LinksToolbar } from '@/components/links/toolbar';
import { clickSummary } from '@/components/shared/click-label';
import { firstParam, guardProgramPage, type SearchParams, Shell } from '../../../_lib/page';
import { hasRole } from '../../../_lib/page-access';
import { WRITE_ROLES } from '@/app/api/programs/_shared/access';
import '@/styles/links.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Links' };

export default async function LinksPage({ params, searchParams }: { params: Promise<{ programId: string }>; searchParams: SearchParams }) {
  const { programId } = await params;
  return guardProgramPage('links', programId, searchParams, async (context, { db }) => {
    const query = await searchParams;
    const { orgId, orgParam, program } = context;
    const canWrite = hasRole(context, WRITE_ROLES);
    const { table, isGoalUnknown, run, targets, isLaborCosted } = await withTenantTx(db, orgId, async (trx) => ({
      ...(await loadTable(trx, orgId, program.id, firstParam(query.goal))),
      targets: canWrite ? await loadLinkTargets(trx, orgId, program.id) : { buckets: [], destinations: [], hosts: [], tags: [] },
      isLaborCosted: await hasLaborRate(trx, orgId, program.id),
    }));

    const view = firstParam(query.view) === 'first' ? 'first' : 'last';
    // Without a labor rate the loaded cost would only repeat the cash cost under a bigger name.
    const basis = firstParam(query.cost) === 'cash' || (query.cost === undefined && !isLaborCosted) ? 'cash' : 'loaded';
    const rows = buildTableView(table, { view, basis });
    const groups = groupsOf(rows);
    const group = groups.find((name) => name === firstParam(query.group)) ?? null;
    const goalLabel = table.goal_options.find(({ stage_key: key }) => key === table.goal_stage_key)?.label ?? null;
    const total = table.rows.find((row) => row.row_kind === 'total');

    return (
      <Shell context={context} active="links" title={program.name}>
        {isGoalUnknown ? <Banner tone="stale"><p>This program no longer has the goal in the address. It shows the default goal instead.</p></Banner> : null}
        <LinksToolbar
          programId={program.id} orgParam={orgParam} goals={table.goal_options} goal={table.goal_stage_key} view={view} basis={basis} groups={groups} group={group}
          clicks={clickSummary(total ?? { edge_clicks: 0, origin_arrivals: 0, click_origin_mode: 'none' })}
        />
        <LinksScreen
          orgId={orgId} programId={program.id} timezone={table.timezone} table={rows} group={group} goal={table.goal_stage_key} view={view} basis={basis} canWrite={canWrite}
          isSealed={program.sealedAt !== null} targets={targets} run={run} windowDays={table.window_days}
          labels={{
            goal: goalLabel, currency: table.currency, hasRun: table.attribution_run_id !== null,
            view: view === 'first' ? 'First touch' : 'Last touch', basis: basis === 'cash' ? 'Cash' : 'Loaded',
          }}
        />
      </Shell>
    );
  });
}
