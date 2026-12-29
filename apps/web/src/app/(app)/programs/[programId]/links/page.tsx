import { clickOriginModeOf, ConnectorCapabilityManifestSchema, LinkRowSchema, type LinkRow } from '@waggle/contracts/dtos';
import { isIncompleteViewEnabled } from '@waggle/contracts/navigation';
import { type TenantTx, withTenantTx } from '@waggle/db';
import { sql } from 'kysely';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { getDb } from '@/lib/db';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Links' };

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * Walking-skeleton stub (WS-1); L5 replaces this file.
 *
 * There is no session yet, so no request can prove which tenant it belongs to. The page therefore
 * exists only when the skeleton runner names its synthetic tenants, and is a 404 everywhere else.
 */
export default async function LinksPage({ params }: { params: Promise<{ programId: string }> }) {
  const orgIds = (process.env.B0_SKELETON_ORG_IDS ?? '').split(',').filter(Boolean);
  const { programId } = await params;
  if (orgIds.length === 0 || !UUID.test(programId)) notFound();

  let view: LinksView | null = null;
  for (const orgId of orgIds) {
    view ??= await withTenantTx(getDb(), orgId, (trx) => loadLinks(trx, programId));
  }
  if (!view) notFound();

  const tabs = ['links', ...(view.incompleteEnabled ? ['incomplete'] : []), 'overview', 'learnings'];
  return (
    <div className="mx-auto max-w-6xl p-6">
      <nav aria-label="Program" className="flex gap-6 border-b border-white/8 pb-3 text-(--wg-text-secondary)">
        {tabs.map((tab) => (
          <a key={tab} href={`/programs/${programId}/${tab}`} aria-current={tab === 'links' ? 'page' : undefined} className="py-1 capitalize aria-[current=page]:text-(--wg-text-primary)">
            {tab}
          </a>
        ))}
        <a href="/settings" className="py-1">Settings</a>
      </nav>
      <main>
        <h1 className="py-4 text-base font-medium">{view.programName}</h1>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left tabular-nums">
            <thead className="bg-(--wg-surface-sticky) text-(--wg-text-secondary)">
              <tr className="h-(--wg-row-comfortable)">
                <Head>Placement</Head>
                <Head>Ref</Head>
                <Head numeric>Edge clicks</Head>
                <Head numeric>Origin arrivals</Head>
                <Head>Click origin</Head>
                <Head numeric>First touch</Head>
                <Head numeric>Last touch</Head>
                <Head numeric>Loaded cost</Head>
              </tr>
            </thead>
            <tbody>
              {view.rows.map((row) => (
                <tr key={row.id} data-row-kind={row.row_kind} className="h-(--wg-row-comfortable) border-b border-white/8 hover:bg-(--wg-surface-active)">
                  <th scope="row" className="px-3 font-normal">{row.label}</th>
                  <td className="px-3 font-(family-name:--wg-font-mono) text-(--wg-text-mono)">{row.ref_code}</td>
                  <Numeric column="edge_clicks">{row.edge_clicks}</Numeric>
                  <Numeric column="origin_arrivals">{row.origin_arrivals}</Numeric>
                  <td data-column="click_origin_mode" className="px-3 capitalize">{row.click_origin_mode}</td>
                  <Numeric column="first_touch">{row.first_touch_conversions}</Numeric>
                  <Numeric column="last_touch">{row.last_touch_conversions}</Numeric>
                  <Numeric column="loaded_cost">{row.loaded_cents === null ? null : formatCents(row.loaded_cents, view.currency)}</Numeric>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </main>
    </div>
  );
}

function Head({ children, numeric = false }: { children: ReactNode; numeric?: boolean }) {
  return <th scope="col" className={`px-3 font-medium whitespace-nowrap ${numeric ? 'text-right' : ''}`}>{children}</th>;
}

/** An unavailable value renders as an em dash, never as zero (V3 §1). */
function Numeric({ column, children }: { column: string; children: ReactNode }) {
  return <td data-column={column} className="px-3 text-right">{children ?? <span aria-label="Not available">—</span>}</td>;
}

function formatCents(cents: number, currency: string): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
}

interface LinksView {
  programName: string;
  currency: string;
  incompleteEnabled: boolean;
  rows: LinkRow[];
}

async function loadLinks(trx: TenantTx, programId: string): Promise<LinksView | null> {
  const program = await trx.selectFrom('program').select(['name', 'currency']).where('id', '=', programId).executeTakeFirst();
  if (!program) return null;

  const connections = await trx
    .selectFrom('connection')
    .select('capability_manifest_json')
    .where('status', '=', 'active')
    .where((eb) => eb.or([eb('program_id', '=', programId), eb('program_id', 'is', null)]))
    .execute();
  const manifests = connections.flatMap(({ capability_manifest_json }) => {
    const parsed = ConnectorCapabilityManifestSchema.safeParse(capability_manifest_json);
    return parsed.success ? [parsed.data] : [];
  });

  const placements = await trx
    .selectFrom('placement_ref as p')
    .innerJoin('source_bucket as b', (join) => join.onRef('b.org_id', '=', 'p.org_id').onRef('b.id', '=', 'p.source_bucket_id'))
    .select(['p.id', 'p.source_bucket_id', 'p.label', 'b.channel_group', 'p.ref_code', 'p.published_form', 'p.is_nurture', 'p.status'])
    .where('p.program_id', '=', programId)
    .orderBy('b.sort_order')
    .orderBy('p.label')
    .execute();
  const clicks = await trx
    .selectFrom('rollup_daily')
    .select((eb) => [
      'placement_ref_id',
      eb.fn.sum<string>('edge_clicks').as('edge_clicks'),
      eb.fn.sum<string>('origin_arrivals').as('origin_arrivals'),
      eb.fn.sum<string>('carry_hits').as('carry_hits'),
      eb.fn.sum<string>('shared_touches').as('shared_touches'),
      sql<LinkRow['provenance']>`array_agg(distinct provenance)`.as('provenance'),
    ])
    .where('program_id', '=', programId)
    .where('placement_ref_id', 'is not', null)
    .groupBy('placement_ref_id')
    .execute();
  const costs = await trx
    .selectFrom('cost_entry')
    .select((eb) => ['placement_ref_id', eb.fn.sum<string>('cash_cents').as('cash_cents'), eb.fn.sum<string>('loaded_cents').as('loaded_cents')])
    .where('program_id', '=', programId)
    .where('status', '=', 'active')
    .where('entry_kind', '=', 'actual')
    .where('placement_ref_id', 'is not', null)
    .groupBy('placement_ref_id')
    .execute();

  const clicksById = new Map(clicks.map((row) => [row.placement_ref_id, row]));
  const costsById = new Map(costs.map((row) => [row.placement_ref_id, row]));
  const rows = placements.map((placement) => {
    const click = clicksById.get(placement.id);
    const cost = costsById.get(placement.id);
    const edgeClicks = Number(click?.edge_clicks ?? 0);
    const originArrivals = Number(click?.origin_arrivals ?? 0);
    return LinkRowSchema.parse({
      row_kind: 'placement_ref',
      id: placement.id,
      parent_id: placement.source_bucket_id,
      label: placement.label,
      channel_group: placement.channel_group,
      ref_code: placement.ref_code,
      published_form: placement.published_form,
      is_nurture: placement.is_nurture,
      status: placement.status,
      edge_clicks: edgeClicks,
      origin_arrivals: originArrivals,
      click_origin_mode: clickOriginModeOf(edgeClicks, originArrivals),
      carry_hits: Number(click?.carry_hits ?? 0),
      shared_touches: Number(click?.shared_touches ?? 0),
      // No attribution run exists before L3, so credit is unavailable rather than zero.
      started_conversions: null,
      first_touch_conversions: null,
      last_touch_conversions: null,
      cost_status: cost ? 'actual' : 'uncosted',
      cash_cents: cost ? Number(cost.cash_cents) : null,
      loaded_cents: cost ? Number(cost.loaded_cents) : null,
      partial_cost: false,
      actual_partial: false,
      provenance: click?.provenance ?? ['first_party'],
    });
  });

  return { programName: program.name, currency: program.currency, incompleteEnabled: isIncompleteViewEnabled(manifests), rows };
}
