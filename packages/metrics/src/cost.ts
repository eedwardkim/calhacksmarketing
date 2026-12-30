import type { CostBreakdown, CostEntry, CostScope } from '@waggle/contracts';
import { loadedCentsOf, periodContains, periodsOverlap, sumCostParts, type CostParts, type Period } from './cost-math';
import { settleCosts } from './cost-settlement';

export { loadedCost, periodContains } from './cost-math';

type CostedBreakdown = Exclude<CostBreakdown, { status: 'uncosted' }>;

/**
 * Cost of one scope (V3 §5.4). Costs are never prorated: an entry counts when its period lies inside
 * the scope's, and one that merely overlaps is left out and reported through partial_cost.
 *
 * The program scope can only guess once it spans several buckets, because an entry does not say which
 * bucket a placement belongs to. A placement cost that is then set against a bucket preset makes the
 * result partial_cost. computeCostTotals knows the placements of every bucket and is exact.
 */
export function computeCostBreakdown(entries: readonly CostEntry[], scope: CostScope): CostBreakdown {
  const rows = entries.filter((entry) => isActiveIn(scope.program_id, entry) && isInScope(entry, scope));
  return breakdownOf(rows, scope, scope);
}

/** Buckets and placements that are missing from `buckets` are not part of any total. */
export function computeCostTotals(input: {
  program_id: string;
  period_start: string;
  period_end: string;
  entries: readonly CostEntry[];
  buckets: readonly { source_bucket_id: string; child_placement_ref_ids: readonly string[] }[];
}): {
  buckets: Map<string, CostBreakdown>;
  channel_total: CostBreakdown;
  shared_overhead: CostBreakdown;
  campaigns: CostBreakdown;
  program_total: CostBreakdown;
  costed_bucket_count: number;
  bucket_count: number;
  coverage_label: string;
} {
  const { program_id, period_start, period_end } = input;
  const period = { period_start, period_end };
  const active = input.entries.filter((entry) => isActiveIn(program_id, entry));
  const ofKind = (kind: 'shared_overhead' | 'campaign') =>
    breakdownOf(active.filter((entry) => entry.scope_kind === kind), period);

  const buckets = new Map(
    input.buckets.map((bucket) => [
      bucket.source_bucket_id,
      computeCostBreakdown(active, { program_id, ...period, scope_kind: 'source_bucket', ...bucket }),
    ]),
  );
  const bucketCosts = [...buckets.values()];
  const costedCount = bucketCosts.filter(isCosted).length;

  const channelTotal = addBreakdowns(bucketCosts, costedCount < buckets.size);
  const sharedOverhead = ofKind('shared_overhead');
  const campaigns = ofKind('campaign');
  return {
    buckets,
    channel_total: channelTotal,
    shared_overhead: sharedOverhead,
    campaigns,
    program_total: addBreakdowns([channelTotal, sharedOverhead, campaigns], false),
    costed_bucket_count: costedCount,
    bucket_count: buckets.size,
    coverage_label: coverageLabel(costedCount, buckets.size),
  };
}

/** The `Total` row (V3 §6): uncosted buckets contribute neither cents nor goals. */
export function computeCostPerGoal(input: {
  basis: 'cash' | 'loaded';
  buckets: readonly { cost: CostBreakdown; goals: number }[];
}): { cents_per_goal: number | null; costed_buckets: number; total_buckets: number; label: string } {
  let cents = 0;
  let goals = 0;
  let costedCount = 0;
  for (const bucket of input.buckets) {
    if (!isCosted(bucket.cost)) continue;
    cents += input.basis === 'cash' ? bucket.cost.cash_cents : bucket.cost.loaded_cents;
    goals += bucket.goals;
    costedCount += 1;
  }
  return {
    cents_per_goal: goals > 0 ? Math.round(cents / goals) : null,
    costed_buckets: costedCount,
    total_buckets: input.buckets.length,
    label: coverageLabel(costedCount, input.buckets.length),
  };
}

function breakdownOf(rows: readonly CostEntry[], period: Period, scope?: CostScope): CostBreakdown {
  const counted = rows.filter((entry) => periodContains(period, entry));
  const cutOff = rows.some((entry) => !periodContains(period, entry) && periodsOverlap(period, entry));
  const settled = settleCosts(counted, scope?.scope_kind === 'program' && scope.source_bucket_ids.length !== 1);
  return toBreakdown({
    currency: singleCurrency(counted),
    isActual: counted.some((entry) => entry.entry_kind === 'actual'),
    parts: settled.parts,
    partial_cost: cutOff || settled.is_guess || hasCoverageGap(counted, scope),
    actual_partial: settled.actual_partial,
  });
}

function addBreakdowns(items: readonly CostBreakdown[], hasGap: boolean): CostBreakdown {
  const costed = items.filter(isCosted);
  return toBreakdown({
    currency: singleCurrency(costed),
    isActual: costed.some((item) => item.status === 'actual'),
    parts: sumCostParts(costed),
    partial_cost: hasGap || items.some((item) => item.partial_cost),
    actual_partial: costed.some((item) => item.actual_partial),
  });
}

function toBreakdown(input: {
  /** Null when nothing is costed. */
  currency: string | null;
  isActual: boolean;
  parts: CostParts;
  partial_cost: boolean;
  actual_partial: boolean;
}): CostBreakdown {
  const { currency, parts, partial_cost, actual_partial } = input;
  if (currency === null) {
    return {
      status: 'uncosted',
      cash_cents: null,
      labor_cents: null,
      in_kind_cents: null,
      loaded_cents: null,
      currency: null,
      partial_cost,
      actual_partial: false,
    };
  }
  return {
    status: input.isActual ? 'actual' : 'preset',
    cash_cents: parts.cash_cents,
    labor_cents: parts.labor_cents,
    in_kind_cents: parts.in_kind_cents,
    loaded_cents: loadedCentsOf(parts),
    currency,
    partial_cost,
    actual_partial,
  };
}

function singleCurrency(items: readonly { currency: string }[]): string | null {
  const [currency, ...others] = new Set(items.map((item) => item.currency));
  if (others.length > 0) throw new RangeError('costs in different currencies cannot be added');
  return currency ?? null;
}

function isCosted(cost: CostBreakdown): cost is CostedBreakdown {
  return cost.status !== 'uncosted';
}

function isActiveIn(programId: string, entry: CostEntry): boolean {
  return entry.status === 'active' && entry.program_id === programId;
}

function isInScope(entry: CostEntry, scope: CostScope): boolean {
  switch (scope.scope_kind) {
    case 'program':
      return (
        entry.scope_kind !== 'source_bucket' ||
        scope.source_bucket_ids.length === 0 ||
        scope.source_bucket_ids.includes(entry.source_bucket_id)
      );
    case 'source_bucket':
      return entry.scope_kind === 'placement_ref'
        ? scope.child_placement_ref_ids.includes(entry.placement_ref_id)
        : entry.source_bucket_id === scope.source_bucket_id;
    case 'placement_ref':
      return entry.placement_ref_id === scope.placement_ref_id;
    case 'campaign':
      return entry.campaign_id === scope.campaign_id;
  }
}

/** Whether something that should have a cost of its own has none. */
function hasCoverageGap(counted: readonly CostEntry[], scope?: CostScope): boolean {
  if (scope?.scope_kind === 'program') {
    return scope.source_bucket_ids.some((id) => !counted.some((entry) => entry.source_bucket_id === id));
  }
  if (scope?.scope_kind === 'source_bucket') {
    if (counted.some((entry) => entry.scope_kind === 'source_bucket')) return false;
    const missing = scope.child_placement_ref_ids.filter((id) => !counted.some((entry) => entry.placement_ref_id === id));
    return missing.length > 0 && missing.length < scope.child_placement_ref_ids.length;
  }
  return false;
}

function coverageLabel(costed: number, total: number): string {
  return `(${costed} of ${total} buckets costed)`;
}
