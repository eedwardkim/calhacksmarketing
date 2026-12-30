import { withTenantTx } from '@waggle/db';
import type { Metadata } from 'next';
import { OverviewScreen } from '@/components/overview/overview-screen';
import { firstParam, guardProgramPage, type SearchParams, Shell } from '../../../_lib/page';
import { loadOverviewPage } from './load';
import '@/styles/insights.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Overview' };

export default async function OverviewPage({ params, searchParams }: { params: Promise<{ programId: string }>; searchParams: SearchParams }) {
  const { programId } = await params;
  const goal = firstParam((await searchParams).goal);
  return guardProgramPage('overview', programId, searchParams, async (context, container) => {
    const { orgId, orgParam, program } = context;
    const data = await withTenantTx(container.db, orgId, (trx) => loadOverviewPage(trx, orgId, program.id, goal));
    return (
      <Shell context={context} active="overview" title={program.name}>
        <OverviewScreen data={data} orgParam={orgParam} />
      </Shell>
    );
  });
}
