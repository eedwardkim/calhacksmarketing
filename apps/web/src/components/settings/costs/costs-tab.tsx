'use client';

import { Banner, Button, Empty, Section, SelectField } from '@waggle/ui';
import { useCallback, useState } from 'react';
import { z } from 'zod';
import type { ApiClient } from '../../../lib/api-client';
import { ConfirmDialog } from '../form/confirm-dialog';
import { Loaded } from '../load/loaded';
import { Notice } from '../load/notice';
import { useApi, useLoad } from '../load/use-load';
import { ReadOnlyNote } from '../permission-required';
import type { SettingsProgram } from '../types';
import { CostDialog } from './cost-dialog';
import {
  BucketListSchema, CampaignListSchema, type CostEntry, CostEntrySchema, type CostTargets, LinkListSchema, targetName, uncostedBuckets,
} from './cost-entries';
import { CostTable, UncostedTable } from './cost-table';

const CostListSchema = z.object({ items: z.array(CostEntrySchema) });

const FILTERS = [
  { value: 'active', label: 'In force' },
  { value: 'superseded', label: 'Superseded' },
  { value: 'all', label: 'All' },
];

type Dialog = { kind: 'create' } | { kind: 'replace' | 'withdraw'; entry: CostEntry } | null;

async function loadCosts(api: ApiClient, programId: string, signal: AbortSignal): Promise<{ entries: CostEntry[]; targets: CostTargets }> {
  const query = { program_id: programId };
  const [entries, buckets, campaigns, links] = await Promise.all([
    api.call('GET', '/api/costs', { query: { ...query, status: 'all' }, schema: CostListSchema, signal }),
    api.call('GET', '/api/source-buckets', { query, schema: BucketListSchema, signal }),
    api.call('GET', '/api/campaigns', { query, schema: CampaignListSchema, signal }),
    api.call('GET', '/api/links', { query, schema: LinkListSchema, signal }),
  ]);
  return { entries: entries.items, targets: { buckets: buckets.items, campaigns: campaigns.items, links: links.items } };
}

export function CostsTab({ orgId, program, canEdit }: { orgId: string; program: SettingsProgram; canEdit: boolean }) {
  const api = useApi(orgId);
  const [filter, setFilter] = useState('active');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState({ message: '', subsetPeriod: false });
  const list = useLoad(useCallback((signal: AbortSignal) => loadCosts(api, program.id, signal), [api, program.id]));

  async function finish(message: string, subsetPeriod = false) {
    await list.reload();
    setDialog(null);
    setNotice({ message, subsetPeriod });
  }

  return (
    <>
      <Section title="Cost presets and actuals">
        <p className="wg-secondary">
          A preset is what you plan to spend, an actual is what you spent. Entries are never edited: record a new one for the same item, kind and period and it
          replaces the old one, which stays in the history.
        </p>
        {canEdit ? (
          <div className="wg-actions">
            <Button variant="primary" disabled={list.data === null} onClick={() => setDialog({ kind: 'create' })}>Record a cost</Button>
          </div>
        ) : (
          <ReadOnlyNote roles="Only owners, admins and marketers" action="record costs" />
        )}
        <Notice message={notice.message} />
        {notice.subsetPeriod ? (
          <Banner tone="stale" live>
            <p>Another cost covers some of the same days and stays in force next to the new one.</p>
            <p className="wg-secondary">Check that no day is counted twice. Withdraw or replace the entry that should not count.</p>
          </Banner>
        ) : null}
        <Loaded state={list} what="costs">
          {({ entries, targets }) => {
            const shown = entries.filter((entry) => filter === 'all' || entry.status === filter);
            return (
              <>
                <div className="wg-form">
                  <SelectField label="Show" options={FILTERS} value={filter} onChange={(event) => setFilter(event.target.value)} />
                </div>
                {shown.length === 0 ? (
                  <Empty>
                    {entries.length === 0
                      ? 'No costs yet. Record one to see what a goal costs. Until then every cost stays unavailable, not zero.'
                      : 'No entries with this status. Choose another one above.'}
                  </Empty>
                ) : (
                  <CostTable
                    entries={shown}
                    targets={targets}
                    canEdit={canEdit}
                    onReplace={(entry) => setDialog({ kind: 'replace', entry })}
                    onWithdraw={(entry) => setDialog({ kind: 'withdraw', entry })}
                  />
                )}
              </>
            );
          }}
        </Loaded>
      </Section>
      {list.data ? <Uncosted entries={list.data.entries} targets={list.data.targets} /> : null}
      {list.data && (dialog?.kind === 'create' || dialog?.kind === 'replace') ? (
        <CostDialog
          api={api}
          program={program}
          targets={list.data.targets}
          replaces={dialog.kind === 'replace' ? dialog.entry : null}
          onSaved={finish}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {list.data && dialog?.kind === 'withdraw' ? (
        <ConfirmDialog
          title={`Withdraw the cost of ${targetName(dialog.entry, list.data.targets)}?`}
          confirmLabel="Withdraw cost"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await api.call('DELETE', `/api/costs/${dialog.entry.id}`);
            await finish('The cost was withdrawn. It stays in the history as superseded.');
          }}
        >
          <p>
            The entry for {dialog.entry.period_start} to {dialog.entry.period_end} stops counting and nothing takes its place. Entries that it replaced do not
            come back.
          </p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}

function Uncosted({ entries, targets }: { entries: readonly CostEntry[]; targets: CostTargets }) {
  const buckets = uncostedBuckets(entries, targets);
  if (buckets.length === 0) return null;
  return (
    <Section title="Without a cost">
      <p className="wg-secondary">Nothing is in force for these source buckets or their links. Their cost is unavailable, not zero.</p>
      <UncostedTable buckets={buckets} />
    </Section>
  );
}
