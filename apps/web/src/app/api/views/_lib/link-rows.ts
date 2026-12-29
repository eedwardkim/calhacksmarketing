import type { CostBreakdown, CostEntry } from '@waggle/contracts/domain';
import { type LinkRow, LinkRowSchema } from '@waggle/contracts/dtos';
import { PROVENANCES, type Provenance } from '@waggle/contracts/enums';
import { computeCostBreakdown, computeCostTotals, summarizeClicks } from '@waggle/metrics';
import { type BucketRow, type ClickRow, costPeriod, type CreditRow, type PlacementRow, type ProgramContext } from './program';

export interface LinkRowsInput {
  context: ProgramContext;
  buckets: readonly BucketRow[];
  placements: readonly PlacementRow[];
  clicks: readonly ClickRow[];
  credits: readonly CreditRow[];
  costs: CostEntry[];
}

const ORIGIN_SEGMENTS = [
  ['edge_redirect', 'Edge redirect'],
  ['origin_arrival', 'Origin arrival'],
  ['none', 'No click tracking'],
] as const;

const NOT_COSTED = { status: 'uncosted', cash_cents: null, loaded_cents: null, partial_cost: false, actual_partial: false } as const;
type RowCost = Pick<CostBreakdown, keyof typeof NOT_COSTED>;

/** Every row of the Links table, parents ahead of their children, Unattributed and the total last (V3 §7.2). */
export function buildLinkRows(input: LinkRowsInput): LinkRow[] {
  const { context, buckets, placements, clicks, credits, costs } = input;
  const period = costPeriod(costs);
  const childrenOf = new Map(buckets.map((bucket) => [bucket.id, placements.filter((placement) => placement.source_bucket_id === bucket.id)]));
  const totals = computeCostTotals({
    program_id: context.program.id,
    ...period,
    entries: costs,
    buckets: buckets.map(({ id }) => ({ source_bucket_id: id, child_placement_ref_ids: (childrenOf.get(id) ?? []).map((child) => child.id) })),
  });
  const costProvenance = (matches: (entry: CostEntry) => boolean) => costs.filter(matches).map((entry) => entry.provenance);
  const row = (fields: Identity, measured: Measured) => toRow(context, fields, measured);

  const rows: LinkRow[] = [];
  for (const bucket of buckets) {
    const children = childrenOf.get(bucket.id) ?? [];
    const childIds = new Set(children.map((child) => child.id));
    const ownClicks = clicks.filter((click) => click.source_bucket_id === bucket.id);
    const ownCredits = credits.filter((credit) => credit.source_bucket_id === bucket.id);
    const main = children.find((child) => child.is_universal_default && child.status === 'active');
    const parent = row(
      {
        row_kind: 'source_bucket', id: bucket.id, label: bucket.name, channel_group: bucket.channel_group, status: 'active',
        is_nurture: bucket.is_nurture_default, ref_code: main?.ref_code ?? null, published_form: main?.published_form ?? null,
      },
      {
        clicks: ownClicks,
        credits: ownCredits,
        cost: totals.buckets.get(bucket.id) ?? NOT_COSTED,
        costProvenance: costProvenance(
          (entry) => entry.source_bucket_id === bucket.id || (entry.placement_ref_id !== null && childIds.has(entry.placement_ref_id)),
        ),
      },
    );
    rows.push(parent);

    if (parent.click_origin_mode === 'mixed') {
      for (const [origin, label] of ORIGIN_SEGMENTS) {
        rows.push(
          row(
            { row_kind: 'origin_segment', parent_id: bucket.id, label, channel_group: bucket.channel_group, is_nurture: bucket.is_nurture_default },
            {
              clicks: ownClicks.filter((click) => click.click_origin === origin),
              credits: ownCredits.filter((credit) => credit.click_origin === origin),
            },
          ),
        );
      }
    }
    for (const child of children) {
      rows.push(
        row(
          {
            row_kind: 'placement_ref', id: child.id, parent_id: bucket.id, label: child.label, channel_group: bucket.channel_group,
            status: child.status, is_nurture: child.is_nurture, ref_code: child.ref_code, published_form: child.published_form,
          },
          {
            clicks: clicks.filter((click) => click.placement_ref_id === child.id),
            credits: credits.filter((credit) => credit.placement_ref_id === child.id),
            cost: computeCostBreakdown(costs, { program_id: context.program.id, ...period, scope_kind: 'placement_ref', placement_ref_id: child.id }),
            costProvenance: costProvenance((entry) => entry.placement_ref_id === child.id),
          },
        ),
      );
    }
  }

  rows.push(...unregisteredRows(input, row));
  const relayed = credits.filter((credit) => credit.credit_kind === 'relay_origin_unknown');
  if (relayed.length > 0) rows.push(row({ row_kind: 'site_origin_unknown', label: 'Site origin unknown' }, { credits: relayed }));
  rows.push(
    row({ row_kind: 'unattributed', label: 'Unattributed' }, { credits: credits.filter((credit) => credit.credit_kind === 'unattributed') }),
    // Costed buckets only. Overhead and campaign costs have no conversions of their own to be divided by.
    row({ row_kind: 'total', label: 'Total' }, {
      clicks,
      credits,
      cost: totals.channel_total,
      costProvenance: costProvenance((entry) => entry.source_bucket_id !== null || entry.placement_ref_id !== null),
    }),
  );
  return rows;
}

/** One row per UTM pair, because each pair is promoted on its own (V3 §2.2). Clicks without a bucket have no pair. */
function unregisteredRows({ clicks, credits }: LinkRowsInput, row: (fields: Identity, measured: Measured) => LinkRow): LinkRow[] {
  const byPair = new Map<string, CreditRow[]>();
  for (const credit of credits) {
    if (credit.credit_kind !== 'unregistered_utm') continue;
    const pair = credit.utm_source || credit.utm_medium ? `${credit.utm_source || '—'} / ${credit.utm_medium || '—'}` : '';
    byPair.set(pair, [...(byPair.get(pair) ?? []), credit]);
  }
  const unplaced = clicks.filter((click) => click.source_bucket_id === null);
  if (summarizeClicks(unplaced).click_origin_mode !== 'none' && !byPair.has('')) byPair.set('', []);
  return [...byPair]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([pair, own]) =>
      row(
        { row_kind: 'unregistered_link', label: pair === '' ? 'Unregistered link' : `Unregistered link: ${pair}` },
        { clicks: pair === '' ? unplaced : [], credits: own },
      ),
    );
}

type Identity = Pick<LinkRow, 'row_kind' | 'label'> & Partial<LinkRow>;

interface Measured {
  clicks?: readonly ClickRow[];
  credits: readonly CreditRow[];
  cost?: RowCost;
  costProvenance?: readonly Provenance[];
}

function toRow(context: ProgramContext, identity: Identity, measured: Measured): LinkRow {
  const { clicks = [], credits, cost = NOT_COSTED, costProvenance = [] } = measured;
  const { goal, started, run } = context;
  const count = (stageId: string | undefined, view: CreditRow['view']) =>
    run && stageId !== undefined
      ? credits.filter((credit) => credit.stage_id === stageId && credit.view === view).reduce((sum, credit) => sum + credit.conversions, 0)
      : null; // unavailable, not zero

  const used = new Set<Provenance>([...clicks.flatMap((click) => click.provenance), ...costProvenance]);
  if (run || used.size === 0) context.conversionProvenance.forEach((provenance) => used.add(provenance));
  return LinkRowSchema.parse({
    id: null,
    parent_id: null,
    channel_group: null,
    ref_code: null,
    published_form: null,
    is_nurture: false,
    status: 'computed',
    ...identity,
    ...summarizeClicks(clicks),
    // Last touch, because the click-to-start ratio asks which click led to the start.
    started_conversions: count(started?.id, 'last_touch'),
    first_touch_conversions: count(goal?.id, 'first_touch'),
    last_touch_conversions: count(goal?.id, 'last_touch'),
    cost_status: cost.status,
    cash_cents: cost.cash_cents,
    loaded_cents: cost.loaded_cents,
    partial_cost: cost.partial_cost,
    actual_partial: cost.actual_partial,
    provenance: PROVENANCES.filter((provenance) => used.has(provenance)),
  });
}
