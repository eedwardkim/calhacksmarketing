'use client';

import { Banner, Button, formatTimestamp } from '@waggle/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { RunStatus } from '../../app/api/views/_lib/program';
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
  run: RunStatus | null;
  windowDays: number;
}

type Form = { kind: 'new' } | { kind: 'promote'; row: RowView };

export function LinksScreen({ orgId, programId, timezone, table, labels, group, goal, view, basis, canWrite, isSealed, targets, run, windowDays }: LinksScreenProps) {
  const router = useRouter();
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const refresh = () => router.refresh();
  // Looked up again after every refresh, so the drawer never shows a row from before a change.
  const inspected = table.buckets.flatMap(({ row, placements }) => [row, ...placements]).find(({ id }) => id === inspectedId) ?? null;

  return (
    <>
      <AttributionRun orgId={orgId} programId={programId} timezone={timezone} run={run} windowDays={windowDays} canRun={canWrite && !isSealed} onDone={refresh} />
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

interface AttributionRunProps {
  orgId: string;
  programId: string;
  timezone: string;
  run: RunStatus | null;
  windowDays: number;
  canRun: boolean;
  onDone: () => void;
}

/** Stays on the page after the first run: new conversions do not start another one by themselves. */
export function AttributionRun({ orgId, programId, timezone, run, windowDays, canRun, onDone }: AttributionRunProps) {
  const { pending, error, run: send } = useRequest();
  const start = () =>
    send(async () => {
      // The window of the run it replaces. Without one the route would go back to its default.
      await createApiClient(orgId).call('POST', `/api/programs/${programId}/attribution-runs`, { body: { window_days: windowDays } });
      onDone();
    });
  return (
    <Banner tone={run && !run.isStale ? 'unavailable' : 'stale'}>
      <p>{runNote(run, timezone)}</p>
      {canRun ? <div className="wg-actions"><Button disabled={pending} onClick={() => void start()}>{pending ? 'Running…' : 'Run attribution'}</Button></div> : null}
      <RequestError error={error} />
    </Banner>
  );
}

function runNote(run: RunStatus | null, timezone: string): string {
  if (!run) return 'No attribution run yet. Conversion and cost-per-goal columns stay empty until one has finished.';
  const asOf = formatTimestamp(run.asOf, timezone);
  return run.isStale
    ? `Conversion and cost-per-goal columns are out of date. They come from the attribution run of ${asOf}, and conversions or touches have changed since. Clicks and costs are current.`
    : `Conversion and cost-per-goal columns come from the attribution run of ${asOf}.`;
}
