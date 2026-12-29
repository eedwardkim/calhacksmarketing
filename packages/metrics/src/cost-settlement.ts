import type { CostEntry } from '@waggle/contracts';
import {
  ZERO_COST,
  carveResidual,
  costPartsOf,
  loadedCentsOf,
  periodContains,
  periodLengthMs,
  sumCostParts,
  type CostParts,
} from './cost-math';

// V3 §5.4. An actual can cover all of its own target's preset, or claim a part of it. What a placement
// comes to in the end then claims a part of its bucket's preset in the same way.

interface Cost {
  entry: CostEntry;
  parts: CostParts;
}

interface Preset extends Cost {
  /** Costs of the same target. */
  claims: Cost[];
}

/** Bucket presets that a placement cost cannot tell apart. They share a drop_key and a period. */
interface PresetPool {
  entry: CostEntry;
  presets: Preset[];
  placementClaims: Cost[];
}

export interface Settlement {
  parts: CostParts;
  actual_partial: boolean;
  /** True when placement costs were set against presets that may belong to another bucket. */
  is_guess: boolean;
}

/**
 * Settles entries that all count. With `poolBucketPresets` the entries may span several buckets, and
 * presets with the same drop_key and period are then settled as one, because an entry does not say
 * which bucket its placement belongs to.
 */
export function settleCosts(entries: readonly CostEntry[], poolBucketPresets: boolean): Settlement {
  // Equally narrow presets are chosen by lowest id, and the result must not depend on the input order.
  const sorted = [...entries].sort((a, b) => (a.id < b.id ? -1 : 1));
  const actuals = sorted.filter((entry) => entry.entry_kind === 'actual');
  const presets: Preset[] = sorted
    .filter((entry) => entry.entry_kind === 'preset')
    .filter((preset) => !actuals.some((actual) => isSameTarget(actual, preset) && periodContains(actual, preset)))
    .map((entry) => ({ entry, parts: costPartsOf(entry), claims: [] }));

  const unmatched: Cost[] = [];
  for (const entry of actuals) {
    const own = narrowestAround(entry, presets.filter((preset) => isSameTarget(preset.entry, entry)));
    (own?.claims ?? unmatched).push({ entry, parts: costPartsOf(entry) });
  }

  const pools = poolPresets(presets.filter(isBucketLevel), poolBucketPresets);
  const settledPresets = presets
    .filter((preset) => !isBucketLevel(preset))
    .map((preset) => ({ entry: preset.entry, ...settlePool([preset], []) }));

  const standalone: CostParts[] = [];
  for (const cost of [...unmatched, ...settledPresets]) {
    const pool = cost.entry.scope_kind === 'placement_ref' ? narrowestAround(cost.entry, pools) : undefined;
    if (pool) pool.placementClaims.push(cost);
    else standalone.push(cost.parts);
  }

  const settledPools = pools.map((pool) => settlePool(pool.presets, pool.placementClaims));
  return {
    parts: sumCostParts([...standalone, ...settledPools.map((pool) => pool.parts)]),
    actual_partial: [...settledPresets, ...settledPools].some((settled) => settled.actual_partial),
    is_guess: poolBucketPresets && pools.some((pool) => pool.placementClaims.some(reducesPreset)),
  };
}

function settlePool(presets: readonly Preset[], placementClaims: readonly Cost[]): Omit<Settlement, 'is_guess'> {
  const replacing = placementClaims.filter((claim) => claim.entry.replaces_preset);
  const carving = placementClaims.filter((claim) => !claim.entry.replaces_preset && isCarveOut(claim));

  // Each replacing claim removes one preset. If it is unknown which, assume the largest.
  const remaining = presets
    .map((preset) => {
      const parts = residualAfter(preset);
      return { parts, actual_partial: preset.claims.some(isCarveOut) && loadedCentsOf(parts) > 0 };
    })
    .sort((a, b) => loadedCentsOf(b.parts) - loadedCentsOf(a.parts))
    .slice(replacing.length);
  const residual = carveResidual(sumCostParts(remaining.map(partsOf)), sumCostParts(carving.map(partsOf)));

  return {
    parts: sumCostParts([residual, ...presets.flatMap((preset) => preset.claims).map(partsOf), ...placementClaims.map(partsOf)]),
    actual_partial: carving.length > 0 ? loadedCentsOf(residual) > 0 : remaining.some((preset) => preset.actual_partial),
  };
}

function residualAfter(preset: Preset): CostParts {
  if (preset.claims.some((claim) => claim.entry.replaces_preset)) return ZERO_COST;
  return carveResidual(preset.parts, sumCostParts(preset.claims.filter(isCarveOut).map(partsOf)));
}

function poolPresets(presets: readonly Preset[], byPeriod: boolean): PresetPool[] {
  const pools = new Map<string, PresetPool>();
  for (const preset of presets) {
    const { id, drop_key, period_start, period_end } = preset.entry;
    const key = byPeriod ? JSON.stringify([drop_key, period_start, period_end]) : id;
    const pool = pools.get(key);
    if (pool) pool.presets.push(preset);
    else pools.set(key, { entry: preset.entry, presets: [preset], placementClaims: [] });
  }
  return [...pools.values()];
}

/** The shortest period with the same drop_key around the entry's own; the first one wins a tie. */
function narrowestAround<T extends { entry: CostEntry }>(entry: CostEntry, candidates: readonly T[]): T | undefined {
  return candidates
    .filter((candidate) => candidate.entry.drop_key === entry.drop_key && periodContains(candidate.entry, entry))
    .reduce<T | undefined>(
      (best, candidate) =>
        best && periodLengthMs(best.entry) <= periodLengthMs(candidate.entry) ? best : candidate,
      undefined,
    );
}

function isSameTarget(a: CostEntry, b: CostEntry): boolean {
  return (
    a.scope_kind === b.scope_kind &&
    a.source_bucket_id === b.source_bucket_id &&
    a.placement_ref_id === b.placement_ref_id &&
    a.campaign_id === b.campaign_id &&
    a.drop_key === b.drop_key
  );
}

function isBucketLevel(cost: Cost): boolean {
  return cost.entry.scope_kind === 'source_bucket';
}

function isCarveOut(cost: Cost): boolean {
  return cost.entry.allocation_mode === 'carve_out';
}

function reducesPreset(cost: Cost): boolean {
  return isCarveOut(cost) || cost.entry.replaces_preset;
}

function partsOf(item: { parts: CostParts }): CostParts {
  return item.parts;
}
