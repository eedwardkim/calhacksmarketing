import { withTenantTx } from '@waggle/db';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { IncompleteScreen } from '@/components/incomplete/incomplete-screen';
import { loadIncompletePage } from '@/components/incomplete/load';
import { programHref } from '@/components/shell/hrefs';
import { getWebEnv } from '@/lib/env';
import { guardProgramPage, type SearchParams, Shell } from '../../../_lib/page';
import '@/styles/incomplete.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Incomplete' };

export default async function IncompletePage({ params, searchParams }: { params: Promise<{ programId: string }>; searchParams: SearchParams }) {
  const { programId } = await params;
  return guardProgramPage('incomplete', programId, searchParams, async (context, { db }) => {
    const { orgId, orgParam, userId, program } = context;
    // No connector reports progress, so there is nothing this page could show (V3 §7.2, state 1).
    if (!program.incompleteEnabled) redirect(programHref(program.id, 'links', orgParam));
    const data = await withTenantTx(db, orgId, (trx) =>
      loadIncompletePage(trx, getWebEnv(), { orgId, userId, programId: program.id, manifests: program.manifests, now: new Date() }),
    );
    return (
      <Shell context={context} active="incomplete" title={program.name}>
        <IncompleteScreen orgId={orgId} programId={program.id} timezone={program.timezone} data={data} />
      </Shell>
    );
  });
}
