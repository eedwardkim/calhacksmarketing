import type { CostBreakdown } from '@waggle/contracts/domain';
import type { LinkRow, LinksTableDto } from '@waggle/contracts/dtos';
import { computeClickRatios, computeCostPerGoal } from '@waggle/metrics';

// Turns the rows of the API into what the table shows. It runs on the server and passes plain values on.

export type TouchView = 'last' | 'first';
export type CostBasis = 'loaded' | 'cash';

export interface TableOptions {
  view: TouchView;
  basis: CostBasis;
}

/** Null always means "not available", and the cell says why. */
export interface RowView {
  key: string;
  kind: LinkRow['row_kind'];
  /** Set for source buckets and placements, the only rows that can be inspected. */
  id: string | null;
  /** The placement whose QR code this row offers. Computed rows have none. */
  qrPlacementId: string | null;
  label: string;
  group: string | null;
  refCode: string | null;
  publishedForm: LinkRow['published_form'];
  isRetired: boolean;
  isNurture: boolean;
  edgeClicks: number;
  originArrivals: number;
  clickMode: LinkRow['click_origin_mode'];
  started: number | null;
  goals: number | null;
  firstTouch: number | null;
  lastTouch: number | null;
  /** From start to goal, as a fraction. */
  conversion: number | null;
  clickToStart: number | null;
  cpcCents: number | null;
  costCents: number | null;
  costPerGoalCents: number | null;
  costStatus: LinkRow['cost_status'];
  isCostPartial: boolean;
  /** "(X of Y buckets costed)", on the total only. */
  coverage: string | null;
  /** The pair an unregistered link can be promoted by. */
  utm: { source: string; medium: string } | null;
}

export interface BucketView {
  row: RowView;
  /** Subtotals per click origin. Only a mixed bucket has them. */
  segments: RowView[];
  placements: RowView[];
}

export interface TableView {
  buckets: BucketView[];
  /** Unregistered links and arrivals through a site we cannot name. */
  unplaced: RowView[];
  unattributed: RowView | null;
  total: RowView | null;
}

export function buildTableView(table: LinksTableDto, options: TableOptions): TableView {
  const views = table.rows.map((row, index) => toRowView(row, index, table, options));
  const at = (kind: LinkRow['row_kind']) => views.filter((view) => view.kind === kind);
  const childrenOf = (bucketId: string | null, kind: LinkRow['row_kind']) =>
    views.filter((view, index) => view.kind === kind && table.rows[index]?.parent_id === bucketId);
  return {
    buckets: at('source_bucket').map((row) => ({
      row,
      segments: childrenOf(row.id, 'origin_segment'),
      placements: childrenOf(row.id, 'placement_ref'),
    })),
    unplaced: [...at('unregistered_link'), ...at('site_origin_unknown')],
    unattributed: at('unattributed')[0] ?? null,
    total: at('total')[0] ?? null,
  };
}

function toRowView(row: LinkRow, index: number, table: LinksTableDto, { view, basis }: TableOptions): RowView {
  const goals = goalsOf(row, view);
  const cost = row.row_kind === 'total' ? totalCostPerGoal(table, { view, basis }) : costPerGoal([row], { view, basis });
  const costCents = basis === 'cash' ? row.cash_cents : row.loaded_cents;
  const ratios = computeClickRatios({
    edge_clicks: row.edge_clicks, origin_arrivals: row.origin_arrivals, started: row.started_conversions, impressions: null, cost_cents: costCents,
  });
  return {
    key: row.id ?? `${row.row_kind}-${index}`,
    kind: row.row_kind,
    id: row.id,
    qrPlacementId: qrPlacementOf(row, table.rows),
    label: row.label,
    group: row.channel_group,
    refCode: row.ref_code,
    publishedForm: row.published_form,
    isRetired: row.status === 'retired',
    isNurture: row.is_nurture,
    edgeClicks: row.edge_clicks,
    originArrivals: row.origin_arrivals,
    clickMode: row.click_origin_mode,
    started: row.started_conversions,
    goals,
    firstTouch: row.first_touch_conversions,
    lastTouch: row.last_touch_conversions,
    // Started counts last touches, so only last-touch goals can be compared with it.
    conversion: view === 'last' && goals !== null && row.started_conversions ? goals / row.started_conversions : null,
    clickToStart: ratios.click_to_start,
    cpcCents: ratios.cpc_cents,
    costCents,
    costPerGoalCents: cost.cents,
    costStatus: row.cost_status,
    isCostPartial: row.partial_cost || row.actual_partial,
    coverage: row.row_kind === 'total' ? cost.label : null,
    utm: row.row_kind === 'unregistered_link' ? parseUtmLabel(row.label) : null,
  };
}

const goalsOf = (row: LinkRow, view: TouchView): number | null => (view === 'first' ? row.first_touch_conversions : row.last_touch_conversions);

/**
 * The total divides the cost of the costed buckets by the goals of those same buckets. All conversions of
 * the program would be the wrong divisor: most of them may come from sources nobody has costed yet.
 */
function totalCostPerGoal(table: LinksTableDto, options: TableOptions) {
  return costPerGoal(table.rows.filter((row) => row.row_kind === 'source_bucket'), options);
}

function costPerGoal(rows: readonly LinkRow[], { view, basis }: TableOptions): { cents: number | null; label: string } {
  const result = computeCostPerGoal({ basis, buckets: rows.map((row) => ({ cost: breakdownOf(row), goals: goalsOf(row, view) ?? 0 })) });
  // Without an attribution run the goals are unknown, which is not the same as none.
  const isKnown = rows.some((row) => goalsOf(row, view) !== null);
  return { cents: isKnown ? result.cents_per_goal : null, label: result.label };
}

function breakdownOf(row: LinkRow): CostBreakdown {
  if (row.cost_status === 'uncosted' || row.cash_cents === null || row.loaded_cents === null) {
    return {
      status: 'uncosted', cash_cents: null, labor_cents: null, in_kind_cents: null, loaded_cents: null, currency: null,
      partial_cost: row.partial_cost, actual_partial: false,
    };
  }
  return {
    status: row.cost_status,
    cash_cents: row.cash_cents,
    // The table does not carry the parts, and the division only reads the two sums.
    labor_cents: 0,
    in_kind_cents: 0,
    loaded_cents: row.loaded_cents,
    currency: 'XXX',
    partial_cost: row.partial_cost,
    actual_partial: row.actual_partial,
  };
}

/** Codes are drawn for wrapped links only, and a bucket shows that of its default link. */
function qrPlacementOf(row: LinkRow, rows: readonly LinkRow[]): string | null {
  if (row.ref_code === null || row.published_form === 'direct' || row.status !== 'active') return null;
  if (row.row_kind === 'placement_ref') return row.id;
  return rows.find((other) => other.row_kind === 'placement_ref' && other.parent_id === row.id && other.ref_code === row.ref_code)?.id ?? null;
}

const UTM_PREFIX = 'Unregistered link: ';
const MISSING = '—';

/** The label is the only place that carries the pair. A pair that does not split cleanly is left to the person. */
export function parseUtmLabel(label: string): { source: string; medium: string } | null {
  if (!label.startsWith(UTM_PREFIX)) return null;
  const parts = label.slice(UTM_PREFIX.length).split(' / ');
  const [source = MISSING, medium = MISSING] = parts;
  return parts.length === 2 && source !== MISSING && medium !== MISSING ? { source, medium } : null;
}

export function groupsOf(view: TableView): string[] {
  return [...new Set(view.buckets.flatMap(({ row }) => (row.group === null ? [] : [row.group])))];
}
