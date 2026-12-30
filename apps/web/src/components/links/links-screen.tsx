'use client';

import { Banner, Button } from '@waggle/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { createApiClient } from '../../lib/api-client';
import { RequestError } from '../shared/request-error';
import { useRequest } from '../shared/use-request';
import { Inspector } from './inspector';
import { LinkForm } from './link-form';
import { LinksTable, type TableLabels } from './links-table';
import type { LinkTargets } from './load';
import type { CostBasis, RowView, TableView, TouchView } from './model';

export interface LinksScreenProps {
  orgId: string;
  programId: string;
  timezone: string;
  table: TableView;
  labels: TableLabels;
  group: string | null;
  goal: string | null;
  view: TouchView;
  basis: CostBasis;
  canWrite: boolean;
  isSealed: boolean;
  targets: LinkTargets;
}

type Form = { kind: 'new' } | { kind: 'promote'; row: RowView };

export function LinksScreen({ orgId, programId, timezone, table, labels, group, goal, view, basis, canWrite, isSealed, targets }: LinksScreenProps) {
  const router = useRouter();
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const refresh = () => router.refresh();
  // Looked up again after every refresh, so the drawer never shows a row from before a change.
  const inspected = table.buckets.flatMap(({ row, placements }) => [row, ...placements]).find(({ id }) => id === inspectedId) ?? null;

  return (
    <>
      {labels.hasRun ? null : <FirstRun orgId={orgId} programId={programId} canRun={canWrite && !isSealed} onDone={refresh} />}
      {canWrite ? <div className="wg-actions links-actions"><Button variant="primary" onClick={() => setForm({ kind: 'new' })}>New link</Button></div> : null}
      <div className="wg-split" data-open={inspected !== null || undefined}>
        <LinksTable
          view={table} labels={labels} group={group} canWrite={canWrite} selectedId={inspectedId}
          onInspect={(row) => setInspectedId(row.id)} onPromote={(row) => setForm({ kind: 'promote', row })}
        />
        {inspected ? (
          <Inspector
            key={inspected.id} orgId={orgId} row={inspected} goal={goal} view={view} basis={basis} timezone={timezone} labels={labels} canWrite={canWrite}
            onClose={() => setInspectedId(null)} onChanged={refresh}
          />
        ) : null}
      </div>
      {form ? (
        <LinkForm
          orgId={orgId} programId={programId} targets={targets} isPromotion={form.kind === 'promote'} utm={form.kind === 'promote' ? form.row.utm : null}
          onClose={() => setForm(null)} onChanged={refresh}
        />
      ) : null}
    </>
  );
}

function FirstRun({ orgId, programId, canRun, onDone }: { orgId: string; programId: string; canRun: boolean; onDone: () => void }) {
  const { pending, error, run } = useRequest();
  const start = () =>
    run(async () => {
      await createApiClient(orgId).call('POST', `/api/programs/${programId}/attribution-runs`, { body: {} });
      onDone();
    });
  return (
    <Banner tone="stale">
      <p>No attribution run yet. Conversion and cost-per-goal columns stay empty until one has finished.</p>
      {canRun ? <div className="wg-actions"><Button disabled={pending} onClick={() => void start()}>{pending ? 'Running…' : 'Run attribution'}</Button></div> : null}
      <RequestError error={error} />
    </Banner>
  );
}
