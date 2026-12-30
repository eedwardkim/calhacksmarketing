import { withTenantTx } from '@waggle/db';
import { TabLinks } from '@waggle/ui';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { CreativeTags } from '@/components/learnings/creative-tags';
import { CycleSeal } from '@/components/learnings/cycle-seal';
import { Retention } from '@/components/learnings/retention';
import { learningsTabLinks, learningsTabOf } from '@/components/learnings/tabs';
import { firstParam, guardProgramPage, type SearchParams, Shell } from '../../../_lib/page';
import { loadCreativeTags } from './creative-tags';
import { loadCycleSeal } from './cycle-seal';
import { loadRetention } from './retention';
import '@/styles/insights.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Learnings' };

export default async function LearningsPage({ params, searchParams }: { params: Promise<{ programId: string }>; searchParams: SearchParams }) {
  const { programId } = await params;
  const tab = learningsTabOf(firstParam((await searchParams).tab));
  return guardProgramPage('learnings', programId, searchParams, async (context, container) => {
    const { orgId, orgParam, program } = context;
    // Only the open tab is read.
    const content = await withTenantTx(container.db, orgId, async (trx): Promise<ReactNode> => {
      switch (tab) {
        case 'retention': return <Retention data={await loadRetention(trx, orgId, program.id)} />;
        case 'creative': return <CreativeTags data={await loadCreativeTags(trx, orgId, program.id, program.privacyMode)} />;
        case 'seal': {
          const data = await loadCycleSeal(trx, orgId, program.id, container.provenanceFirewall);
          return <CycleSeal orgId={orgId} programId={program.id} data={data} programSealedAt={program.sealedAt?.toISOString() ?? null} timezone={program.timezone} />;
        }
      }
    });
    return (
      <Shell context={context} active="learnings" title={program.name}>
        <TabLinks label="Learnings" items={learningsTabLinks(program.id, orgParam, tab)} page />
        {content}
      </Shell>
    );
  });
}
