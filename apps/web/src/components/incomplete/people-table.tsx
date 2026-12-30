'use client';

import { INCOMPLETE_SCAN_MAX } from '@waggle/contracts/constants';
import { type IncompleteBrowserItem, type IncompleteBrowserPageDto, IncompleteBrowserPageDtoSchema } from '@waggle/contracts/dtos';
import { Banner, Button, Check, Empty, formatCount, formatIdle, formatTimestamp, SectionProgress, SelectField, Table, Unavailable } from '@waggle/ui';
import { useEffect, useMemo, useState } from 'react';
import { ApiClientError, createApiClient } from '../../lib/api-client';
import { RequestError } from '../shared/request-error';
import { ExportModal } from './export-modal';
import { decodeSource, encodeSource, type Filters, IDLE_OPTIONS, listBody, NO_FILTERS, sourceOptions } from './filters';
import type { StageOption } from './load';
import { RemindersModal } from './reminders-modal';

export interface PeopleTableProps {
  orgId: string;
  programId: string;
  timezone: string;
  stages: readonly StageOption[];
  buckets: readonly { key: string; name: string }[];
  canExport: boolean;
  canRemind: boolean;
}

/** What is on the screen. A new object for every new question, so an answer or a selection can tell whether it still belongs. */
interface View {
  filters: Filters;
  /** Cursors of the pages up to this one. The first page has none. */
  cursors: readonly string[];
}

interface Answer {
  view: View;
  page: IncompleteBrowserPageDto | null;
  error: ApiClientError | null;
}

/**
 * People come from the origin on request and stay in the memory of this component: no storage, no address
 * bar, no cache. Leaving the page forgets them.
 */
export function PeopleTable({ orgId, programId, timezone, stages, buckets, canExport, canRemind }: PeopleTableProps) {
  const api = useMemo(() => createApiClient(orgId), [orgId]);
  const [view, setView] = useState<View>({ filters: NO_FILTERS, cursors: [] });
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [selection, setSelection] = useState<{ view: View; rows: ReadonlySet<number> } | null>(null);
  const [dialog, setDialog] = useState<'export' | 'reminders' | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api
      .call('POST', '/api/incomplete', {
        body: listBody(programId, view.filters, { cursor: view.cursors.at(-1) }), schema: IncompleteBrowserPageDtoSchema, signal: controller.signal,
      })
      .then((page) => setAnswer({ view, page, error: null }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted && error instanceof ApiClientError) setAnswer({ view, page: null, error });
      });
    return () => controller.abort();
  }, [api, programId, view]);

  const { filters, cursors } = view;
  const current = answer?.view === view ? answer : null;
  const page = current?.page ?? null;
  const next = page?.next_cursor ?? null;
  const change = (patch: Partial<Filters>) => setView({ filters: { ...filters, ...patch }, cursors: [] });

  return (
    <>
      <div className="app-toolbar">
        <div className="people-filters">
          <SelectField
            label="Stage" value={filters.stage ?? ''} onChange={(event) => change({ stage: event.target.value || null })}
            options={[{ value: '', label: 'All stages' }, ...stages.map(({ key, label }) => ({ value: key, label }))]}
          />
          <SelectField
            label="Idle for" value={filters.minIdleHours === null ? '' : String(filters.minIdleHours)} options={IDLE_OPTIONS}
            onChange={(event) => change({ minIdleHours: event.target.value === '' ? null : Number(event.target.value) })}
          />
          <SelectField label="Source" value={encodeSource(filters.source)} options={sourceOptions(buckets)} onChange={(event) => change({ source: decodeSource(event.target.value) })} />
        </div>
        <div className="wg-actions">
          {canExport ? <Button onClick={() => setDialog('export')}>Export CSV</Button> : null}
          {canRemind ? <Button onClick={() => setDialog('reminders')}>Send reminders</Button> : null}
        </div>
      </div>

      <RequestError error={current?.error ?? null} />
      {current ? null : <p role="status" className="wg-secondary">Loading people from the origin…</p>}
      {page ? (
        <PeoplePage
          key={cursors.length} page={page} timezone={timezone} stages={stages}
          selected={selection?.view === view ? selection.rows : NOTHING} onSelect={(rows) => setSelection({ view, rows })}
        />
      ) : null}
      <nav className="wg-actions people-pages" aria-label="Pages">
        <Button disabled={cursors.length === 0} onClick={() => setView({ filters, cursors: cursors.slice(0, -1) })}>Previous page</Button>
        <span className="wg-secondary wg-num">Page {cursors.length + 1}</span>
        <Button disabled={next === null} onClick={() => next !== null && setView({ filters, cursors: [...cursors, next] })}>Next page</Button>
        {current?.error ? <Button onClick={() => setView({ filters, cursors: [] })}>Load again</Button> : null}
      </nav>

      {dialog === 'export' ? <ExportModal api={api} programId={programId} filters={filters} stages={stages} buckets={buckets} onClose={() => setDialog(null)} /> : null}
      {dialog === 'reminders' ? <RemindersModal api={api} programId={programId} filters={filters} stages={stages} buckets={buckets} onClose={() => setDialog(null)} /> : null}
    </>
  );
}

const NOTHING: ReadonlySet<number> = new Set();

interface PeoplePageProps {
  page: IncompleteBrowserPageDto;
  timezone: string;
  stages: readonly StageOption[];
  selected: ReadonlySet<number>;
  onSelect: (rows: ReadonlySet<number>) => void;
}

export function PeoplePage({ page, timezone, stages, selected, onSelect }: PeoplePageProps) {
  const { items, loaded_count: loaded, total_incomplete_estimate: estimate, snapshot_at: snapshotAt } = page;
  const toggle = (index: number) => {
    const rows = new Set(selected);
    if (!rows.delete(index)) rows.add(index);
    onSelect(rows);
  };
  const isAll = items.length > 0 && selected.size === items.length;
  return (
    <>
      {page.is_partial_scan ? (
        <Banner tone="stale" live>{`Filtered across ${formatCount(loaded)} loaded records (scan cap: ${formatCount(INCOMPLETE_SCAN_MAX)})`}</Banner>
      ) : null}
      <p className="people-count wg-secondary wg-num">
        {formatCount(items.length)} on this page{estimate === null ? '' : ` · about ${formatCount(estimate)} incomplete at the origin`} · read <span className="wg-mono">{formatTimestamp(snapshotAt, timezone)}</span>
      </p>
      {items.length === 0 ? (
        <Empty>Nobody in the loaded records matches these filters.</Empty>
      ) : (
        <div className="people-table">
          <Table
            label="Incomplete people"
            columns={[
              {
                key: 'select',
                label: (
                  <Check hideLabel checked={isAll} indeterminate={selected.size > 0 && !isAll} onChange={() => onSelect(isAll ? NOTHING : new Set(items.keys()))}>
                    Select all people on this page
                  </Check>
                ),
              },
              { key: 'email', label: 'Email' },
              { key: 'name', label: 'First name' },
              { key: 'stage', label: 'Stage' },
              { key: 'progress', label: 'Progress' },
              { key: 'idle', label: 'Idle', numeric: true },
              { key: 'source', label: 'Source' },
              { key: 'warmth', label: 'Warmth' },
            ]}
          >
            {items.map((item, index) => (
              <tr key={index} data-row-kind="person">
                <td><Check hideLabel checked={selected.has(index)} onChange={() => toggle(index)}>Select {item.email}</Check></td>
                <th scope="row" className="wg-mono">{item.email}</th>
                <td>{item.first_name ?? <Unavailable />}</td>
                <td>{stages.find(({ key }) => key === item.stage_key)?.label ?? item.stage_key}</td>
                <td>{progressOf(item, stages)}</td>
                <td data-numeric>{formatIdle(item.idle_hours)}<span className="people-note wg-mono">{formatTimestamp(item.last_active_at_hour, timezone)}</span></td>
                <td>{sourceOf(item)}</td>
                <td>{item.warmth_tier === null ? <Unavailable /> : <span className="wg-mono">{item.warmth_tier}</span>}</td>
              </tr>
            ))}
          </Table>
        </div>
      )}
      {selected.size > 0 ? (
        <p role="status" className="wg-hint">
          {formatCount(selected.size)} selected on this page. The marks are for your own overview. Exports and reminders follow the filters.
        </p>
      ) : null}
    </>
  );
}

/** The squares need to know every section. When the origin counts others than we do, only its numbers are shown. */
function progressOf(item: IncompleteBrowserItem, stages: readonly StageOption[]) {
  const sections = stages.find(({ key }) => key === item.stage_key)?.sections ?? [];
  const isKnown = sections.length === item.total_sections && item.completed_section_keys.every((done) => sections.some(({ key }) => key === done));
  return (
    <>
      {isKnown ? <SectionProgress sections={sections} completed={item.completed_section_keys} /> : <span className="wg-num">{item.completed_section_keys.length}/{item.total_sections} done</span>}
      {item.furthest_section_label ? <span className="people-note">up to {item.furthest_section_label}</span> : null}
    </>
  );
}

function sourceOf({ source_bucket_label: bucket, placement_ref_code: code, attribution_label: label }: IncompleteBrowserItem) {
  if (bucket === null) return label;
  return (
    <>
      {bucket}
      {code ? <span className="people-note wg-mono">{code}</span> : null}
      <span className="people-note">{label}</span>
    </>
  );
}
