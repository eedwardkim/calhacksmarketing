'use client';

import { type LinkInspectorDto, LinkInspectorDtoSchema } from '@waggle/contracts/dtos';
import {
  Banner, Button, Drawer, Facts, formatCents, formatCount, formatRatio, formatTimestamp, Funnel, Modal, type QrDownload, QrIsland, Section, Status,
  Unavailable,
} from '@waggle/ui';
import { useEffect, useMemo, useState } from 'react';
import { ApiClientError, createApiClient } from '../../lib/api-client';
import { clickSummary } from '../shared/click-label';
import { ProvenanceNote } from '../shared/provenance';
import { RequestError } from '../shared/request-error';
import { useRequest } from '../shared/use-request';
import type { TableLabels } from './links-table';
import type { CostBasis, RowView, TouchView } from './model';

interface InspectorProps {
  orgId: string;
  row: RowView;
  goal: string | null;
  view: TouchView;
  basis: CostBasis;
  timezone: string;
  labels: TableLabels;
  canWrite: boolean;
  onClose: () => void;
  onChanged: () => void;
}

/** Flat, on the right. Loads the details of one bucket or link and offers what can be done with it. */
export function Inspector(props: InspectorProps) {
  const { orgId, row, goal, onClose } = props;
  const [state, setState] = useState<{ details: LinkInspectorDto | null; error: ApiClientError | null }>({ details: null, error: null });
  const api = useMemo(() => createApiClient(orgId), [orgId]);

  useEffect(() => {
    const controller = new AbortController();
    api
      .call('GET', `/api/views/links/${row.id}`, { query: { goal }, schema: LinkInspectorDtoSchema, signal: controller.signal })
      .then((details) => setState({ details, error: null }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted && error instanceof ApiClientError) setState({ details: null, error });
      });
    return () => controller.abort();
  }, [api, goal, row.id, row.isRetired]);

  return (
    <Drawer title={row.label} onClose={onClose}>
      <RequestError error={state.error} />
      {state.details ? <InspectorDetails {...props} details={state.details} /> : state.error ? null : <p role="status" className="wg-secondary">Loading details…</p>}
    </Drawer>
  );
}

const QR_FORMATS = [
  ['Download PNG — Digital (1024px)', { format: 'png', size: 1024 }, '1024.png'],
  ['Download PNG — Print (2048px, ECC Q)', { format: 'png', size: 2048, ecc: 'Q' }, '2048.png'],
  ['Download SVG (Vector, ECC Q)', { format: 'svg', ecc: 'Q' }, 'vector.svg'],
] as const;

export function InspectorDetails({ orgId, row, view, basis, timezone, labels, canWrite, onChanged, details }: InspectorProps & { details: LinkInspectorDto }) {
  const api = createApiClient(orgId);
  const qrPath = `/api/qr/${row.qrPlacementId}`;
  const downloads: QrDownload[] = QR_FORMATS.map(([label, query, suffix]) => ({ label, href: api.url(qrPath, query), filename: `qr-${row.refCode}-${suffix}` }));
  const time = (iso: string | null) => (iso === null ? <Unavailable reason="Nothing recorded yet" /> : <span className="wg-mono">{formatTimestamp(iso, timezone)}</span>);
  return (
    <>
      <Section title="QR code">
        {row.qrPlacementId ? (
          <QrIsland preview={api.url(qrPath, { format: 'svg', ecc: 'Q' })} alt={`QR code for ${row.label}`} downloads={downloads} />
        ) : (
          <p className="wg-secondary">{row.isRetired ? 'A retired link has no QR code.' : 'Only an active short link has a QR code.'}</p>
        )}
      </Section>
      <Section title="Addresses">
        <Facts
          items={[
            ['Short link', address(details.short_url)],
            ['Direct link', address(details.direct_url)],
            ['Leads to', address(details.destination_url)],
            ['Angle', details.angle_tag],
            ['Format', details.format_tag],
          ]}
        />
      </Section>
      <Section title="Funnel">
        <p className="wg-hint">Conversions credited by last touch.</p>
        <Funnel label="Funnel" steps={details.funnel.map((step) => ({ key: step.stage_key, label: step.label, count: step.count, rate: step.rate_from_previous }))} />
        <ProvenanceNote of={details.funnel.map(({ provenance }) => provenance)} />
      </Section>
      <Section title={`Attribution${labels.goal ? `: ${labels.goal}` : ''}`}>
        <Facts large items={[['First touch', countOf(row.firstTouch)], ['Last touch', countOf(row.lastTouch)]]} />
      </Section>
      <Section title="Clicks">
        <Facts
          items={[
            ['Clicks', clickSummary({ edge_clicks: row.edgeClicks, origin_arrivals: row.originArrivals, click_origin_mode: row.clickMode })],
            [cpcLabel(row, labels), row.cpcCents === null ? <Unavailable key="cpc" reason={ratioReason(row)} /> : formatCents(row.cpcCents, labels.currency)],
            ['CTR', <Unavailable key="ctr" reason="No impressions on record" />],
            ['Click-to-start', row.clickToStart === null ? <Unavailable key="cts" reason={ratioReason(row)} /> : formatRatio(row.clickToStart)],
          ]}
        />
        {row.clickMode === 'mixed' ? <p className="wg-hint">Edge clicks and origin arrivals count different things, so there is no ratio over both.</p> : null}
        <ProvenanceNote of={[details.row.provenance]} />
      </Section>
      <Section title="Cost">
        <CostFormula details={details} row={row} view={view} basis={basis} labels={labels} />
      </Section>
      <Section title="Freshness">
        <Facts items={[['Last click', time(details.last_click_at)], ['Last conversion sync', time(details.last_conversion_sync_at)]]} />
      </Section>
      <Section title="Manual note (unverified)">
        {details.manual_note ? <p className="wg-break">{details.manual_note}</p> : <p className="wg-secondary">No note.</p>}
      </Section>
      <Section title="Link versions">
        {details.link_versions.length === 0 ? <p className="wg-secondary">No versions.</p> : null}
        <ol className="links-versions">
          {details.link_versions.map((version) => (
            <li key={version.id}>
              <span>Version {version.version}{version.effective_to === null ? ' (current)' : ''}</span>
              <span className="wg-mono wg-break">{version.destination_url}</span>
              <span className="wg-mono">
                {formatTimestamp(version.effective_from, timezone)} – {version.effective_to === null ? 'now' : formatTimestamp(version.effective_to, timezone)}
              </span>
            </li>
          ))}
        </ol>
      </Section>
      {canWrite && row.kind === 'placement_ref' ? <LinkActions orgId={orgId} row={row} onChanged={onChanged} /> : null}
    </>
  );
}

const countOf = (value: number | null) => (value === null ? <Unavailable reason="No attribution run yet" /> : formatCount(value));
const address = (url: string | null) => (url === null ? null : <span className="wg-mono wg-break">{url}</span>);

/** A cost per click means little without the kind of click and the kind of cost. */
function cpcLabel({ clickMode }: RowView, { basis }: TableLabels): string {
  if (clickMode === 'mixed' || clickMode === 'none') return 'CPC';
  return `CPC (${clickMode === 'edge' ? 'edge clicks' : 'origin arrivals'}, ${basis.toLowerCase()} cost)`;
}

function ratioReason({ clickMode }: RowView): string {
  if (clickMode === 'mixed') return 'Not available for mixed click origins';
  return clickMode === 'none' ? 'No clicks yet' : 'Not enough data';
}

function CostFormula({ details: { cost }, row, view, basis, labels }: Pick<InspectorProps, 'row' | 'view' | 'basis' | 'labels'> & { details: LinkInspectorDto }) {
  if (cost.status === 'uncosted') return <p className="wg-secondary">No cost recorded, so there is no cost per goal.</p>;
  const money = (cents: number) => formatCents(cents, labels.currency);
  const total = basis === 'cash' ? cost.cash_cents : cost.loaded_cents;
  const goals = view === 'first' ? row.firstTouch : row.lastTouch;
  return (
    <>
      <Facts items={[['Cash', money(cost.cash_cents)], ['Labor', money(cost.labor_cents)], ['In kind', money(cost.in_kind_cents)], ['Loaded', money(cost.loaded_cents)]]} />
      <p className="wg-num">
        {basis === 'cash' ? `Cash ${money(total)}` : `Loaded ${money(cost.cash_cents)} + ${money(cost.labor_cents)} + ${money(cost.in_kind_cents)}`}
        {' ÷ '}
        {goals === null ? 'goals not known yet' : `${formatCount(goals)} ${labels.view.toLowerCase()} goals`}
        {' = '}
        {row.costPerGoalCents === null ? <Unavailable reason={goals === null ? 'No attribution run yet' : 'No goals to divide the cost by'} /> : money(row.costPerGoalCents)}
      </p>
      {cost.status === 'preset' ? <Status tone="estimated">Taken from a cost preset, not from an invoice</Status> : null}
      {cost.partial_cost || cost.actual_partial ? <Status tone="stale">Covers only part of the period or of the links</Status> : null}
    </>
  );
}

type EdgeState = 'idle' | 'published' | 'retired' | 'retired_not_published';

/** Retiring only writes to the database. The edge keeps redirecting until the link has been published again. */
function LinkActions({ orgId, row, onChanged }: { orgId: string; row: RowView; onChanged: () => void }) {
  const api = createApiClient(orgId);
  const { pending, error, run } = useRequest();
  const [edge, setEdge] = useState<EdgeState>('idle');
  const [isConfirming, setIsConfirming] = useState(false);
  const usesEdge = row.publishedForm !== 'direct';

  const publish = () => api.call('POST', `/api/links/${row.id}/publish`, { body: {} });
  const publishNow = () =>
    run(async () => {
      await publish();
      setEdge(row.isRetired || edge === 'retired_not_published' ? 'retired' : 'published');
    });
  const retire = () =>
    run(async () => {
      await api.call('DELETE', `/api/links/${row.id}`);
      setIsConfirming(false);
      onChanged();
      if (!usesEdge) return setEdge('retired');
      setEdge('retired_not_published');
      await publish();
      setEdge('retired');
    });

  const isRetired = row.isRetired || edge.startsWith('retired');
  return (
    <Section title="Actions">
      <RequestError error={error} />
      {edge === 'published' ? <Banner tone="measured" live>Published. The edge now serves this version.</Banner> : null}
      {edge === 'retired' ? <Banner tone="measured" live>Retired. The link no longer leads to its destination.</Banner> : null}
      {edge === 'retired_not_published' && !pending ? (
        <Banner tone="error" live>Retired here, but the edge has not confirmed it and may still redirect visitors. Publish again now.</Banner>
      ) : null}
      <div className="wg-actions">
        {usesEdge ? <Button disabled={pending} onClick={() => void publishNow()}>{isRetired ? 'Publish retirement again' : 'Publish to edge'}</Button> : null}
        {isRetired ? null : <Button variant="danger" disabled={pending} onClick={() => setIsConfirming(true)}>Retire link</Button>}
      </div>
      {isConfirming ? (
        <Modal title={`Retire ${row.label}?`} onClose={() => setIsConfirming(false)}>
          <p>Printed codes and shared links stop working within a minute. Past clicks and credit stay. This cannot be undone.</p>
          <RequestError error={error} />
          <div className="wg-actions">
            <Button variant="danger" disabled={pending} onClick={() => void retire()}>Retire link</Button>
            <Button disabled={pending} onClick={() => setIsConfirming(false)}>Keep link</Button>
          </div>
        </Modal>
      ) : null}
    </Section>
  );
}
