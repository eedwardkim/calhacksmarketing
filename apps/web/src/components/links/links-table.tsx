'use client';

import { Button, formatCents, formatCount, formatRatio, Status, Table, Tooltip, Unavailable } from '@waggle/ui';
import { type ReactNode, useState } from 'react';
import type { BucketView, RowView, TableView } from './model';

export interface TableLabels {
  goal: string | null;
  view: 'First touch' | 'Last touch';
  basis: 'Loaded' | 'Cash';
  currency: string;
  hasRun: boolean;
}

interface LinksTableProps {
  view: TableView;
  labels: TableLabels;
  /** Null shows every group. */
  group: string | null;
  canWrite: boolean;
  selectedId: string | null;
  onInspect: (row: RowView) => void;
  onPromote: (row: RowView) => void;
}

const NO_RUN = 'No attribution run yet';
const ALL_GOALS = 'All measured goals';

export function LinksTable({ view, labels, group, canWrite, selectedId, onInspect, onPromote }: LinksTableProps) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) => {
    const next = new Set(open);
    if (!next.delete(key)) next.add(key);
    setOpen(next);
  };
  const buckets = view.buckets.filter(({ row }) => group === null || row.group === group);
  const cells = { labels, canWrite, selectedId, onInspect, onPromote };

  return (
    <div className="links-table">
      <Table
        label="Links by source bucket"
        tall
        columns={[
          { key: 'bucket', label: 'Source bucket' },
          { key: 'link', label: 'Link / origin' },
          { key: 'clicks', label: 'Clicks / scans', numeric: true },
          { key: 'started', label: 'Started', numeric: true },
          { key: 'goal', label: <>{labels.goal ?? 'Goal'}<Note>{labels.view.toLowerCase()}</Note></>, numeric: true },
          { key: 'conversion', label: <Explained text="Goals divided by starts. Both count last touches, so this is empty in the first-touch view.">Conv. %</Explained>, numeric: true },
          {
            key: 'cost',
            label: (
              <Explained text={`${labels.basis} cost divided by ${labels.view.toLowerCase()} goals. The total uses costed buckets only, and their goals.`}>
                {labels.basis} cost / goal
              </Explained>
            ),
            numeric: true,
          },
        ]}
        footer={
          <>
            {view.unattributed ? <Row row={view.unattributed} {...cells} /> : null}
            {view.total ? <Row row={view.total} {...cells} /> : null}
          </>
        }
      >
        {buckets.map((bucket) => <BucketRows key={bucket.row.key} bucket={bucket} isOpen={open.has(bucket.row.key)} onToggle={() => toggle(bucket.row.key)} {...cells} />)}
        {view.unplaced.map((row) => <Row key={row.key} row={row} {...cells} />)}
        {buckets.length === 0 ? <tr><td colSpan={7} className="wg-secondary">No source buckets yet.</td></tr> : null}
      </Table>
      {group === null ? null : <p className="wg-hint">Only the source buckets of {group} are listed. Unregistered links, Unattributed and the total cover every group.</p>}
    </div>
  );
}

type CellProps = Pick<LinksTableProps, 'labels' | 'canWrite' | 'selectedId' | 'onInspect' | 'onPromote'>;

/** The rows below a bucket stay in the document, hidden, so that find-in-page and assistive technology know them once shown. */
function BucketRows({ bucket, isOpen, onToggle, ...cells }: CellProps & { bucket: BucketView; isOpen: boolean; onToggle: () => void }) {
  const { row, segments, placements } = bucket;
  const below = [...segments, ...placements];
  return (
    <>
      <Row
        row={row}
        {...cells}
        toggle={
          below.length > 0 ? (
            <button type="button" className="links-toggle" aria-expanded={isOpen} onClick={onToggle}>
              <span aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
              <span className="wg-sr">Details of {row.label}</span>
            </button>
          ) : null
        }
      />
      {below.map((child) => <Row key={child.key} row={child} hidden={!isOpen} {...cells} />)}
    </>
  );
}

function Row({ row, toggle = null, hidden = false, labels, canWrite, selectedId, onInspect, onPromote }: CellProps & { row: RowView; toggle?: ReactNode; hidden?: boolean }) {
  const isMixed = row.clickMode === 'mixed' && row.kind === 'source_bucket';
  const missing = labels.hasRun ? 'Not measured for this row' : NO_RUN;
  return (
    <tr data-row-kind={row.kind} data-click-origin-mode={row.clickMode} data-open={(row.id !== null && row.id === selectedId) || undefined} hidden={hidden}>
      <th scope="row" data-column="label">
        <span className="links-name">
          {row.kind === 'source_bucket' ? <span className="links-toggle-slot">{toggle}</span> : null}
          {row.id === null ? <span>{row.label}</span> : <button type="button" className="links-inspect" onClick={() => onInspect(row)}>{row.label}</button>}
          {row.isRetired ? <Status tone="error">Retired</Status> : null}
          {row.isNurture ? <span className="wg-muted">Nurture</span> : null}
        </span>
      </th>
      <td data-column="link">{linkCell(row, canWrite, onPromote)}</td>
      <td data-column="clicks" data-numeric>{clicksCell(row)}</td>
      <td data-column="started" data-numeric>{count(row.started, missing)}</td>
      <td data-column="goal" data-numeric>{count(row.goals, missing)}</td>
      <td data-column="conversion" data-numeric>
        {row.conversion === null ? <Unavailable reason={noConversionReason(labels)} /> : formatRatio(row.conversion)}
        {isMixed && row.conversion !== null ? <Note>{ALL_GOALS}</Note> : null}
      </td>
      <td data-column="cost_per_goal" data-numeric>
        {costCell(row, labels)}
        {isMixed && row.costPerGoalCents !== null ? <Note>{ALL_GOALS}</Note> : null}
      </td>
    </tr>
  );
}

function noConversionReason({ hasRun, view }: TableLabels): string {
  if (!hasRun) return NO_RUN;
  return view === 'First touch' ? 'Only available for last touch' : 'No starts to compare with';
}

const count = (value: number | null, reason: string): ReactNode => (value === null ? <Unavailable reason={reason} /> : formatCount(value));

const Note = ({ children }: { children: ReactNode }) => <span className="links-note">{children}</span>;

function Explained({ text, children }: { text: string; children: ReactNode }) {
  return <Tooltip content={text}>{children}</Tooltip>;
}

const FORM_LABELS = { wrapped: 'Short link', direct: 'Direct link', both: 'Short and direct link' } as const;

function linkCell(row: RowView, canWrite: boolean, onPromote: (row: RowView) => void): ReactNode {
  switch (row.kind) {
    case 'source_bucket':
    case 'placement_ref':
      if (row.refCode === null) return <Unavailable reason="No default link" />;
      return (
        <>
          <span className="wg-mono">{row.refCode}</span>
          {row.publishedForm ? <Note>{FORM_LABELS[row.publishedForm]}</Note> : null}
        </>
      );
    case 'unregistered_link':
      return canWrite ? (
        <Button onClick={() => onPromote(row)}>Promote to placement<span className="wg-sr"> ({row.label})</span></Button>
      ) : (
        <span className="wg-muted">Tagged by hand, without a link of ours</span>
      );
    case 'site_origin_unknown': return <span className="wg-muted">Passed on by a site we cannot name</span>;
    case 'unattributed': return <span className="wg-muted">No source on record</span>;
    case 'origin_segment':
    case 'total': return null;
  }
}

function clicksCell(row: RowView): ReactNode {
  if (row.clickMode === 'none') {
    // A link nobody used yet has zero clicks. A row that is not a link has none to count.
    return row.refCode === null ? <Unavailable reason="No click tracking" /> : formatCount(0);
  }
  const edge = <span data-column="edge_clicks">{formatCount(row.edgeClicks)}</span>;
  const origin = <span data-column="origin_arrivals">{formatCount(row.originArrivals)}</span>;
  // Side by side and never added: the two count different things.
  if (row.clickMode === 'mixed') return <>{edge} edge · {origin} origin</>;
  return row.clickMode === 'edge' ? <>{edge}<Note>edge</Note></> : <>{origin}<Note>origin</Note></>;
}

function costCell(row: RowView, { currency, hasRun }: TableLabels): ReactNode {
  const canHaveCost = row.kind === 'source_bucket' || row.kind === 'placement_ref' || row.kind === 'total';
  if (!canHaveCost) return <Unavailable reason="Costs belong to source buckets and links" />;
  return (
    <>
      {row.costPerGoalCents === null ? (
        <Unavailable reason={row.costCents === null ? 'No cost recorded' : hasRun ? 'No goals to divide the cost by' : NO_RUN} />
      ) : (
        formatCents(row.costPerGoalCents, currency)
      )}
      {row.costCents === null || row.kind === 'total' ? null : <Note>of {formatCents(row.costCents, currency)}</Note>}
      {row.coverage ? <Note>{row.coverage}</Note> : null}
      {row.costStatus === 'preset' ? <Status tone="estimated">Preset</Status> : null}
      {row.isCostPartial && row.costStatus !== 'uncosted' ? <Status tone="stale">Partial</Status> : null}
    </>
  );
}
