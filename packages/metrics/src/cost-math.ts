import type { CostEntry } from '@waggle/contracts';

/** Calendar days as YYYY-MM-DD, both ends included. In this form string order is date order. */
export interface Period {
  period_start: string;
  period_end: string;
}

/** Loaded cents are always derived from the three parts, so they cannot drift apart. */
export interface CostParts {
  cash_cents: number;
  labor_cents: number;
  in_kind_cents: number;
}

export const ZERO_COST: CostParts = { cash_cents: 0, labor_cents: 0, in_kind_cents: 0 };

/** V3 §6: integer half-up cents. Without a rate the labor is unknown, which must not turn into zero. */
export function loadedCost(input: {
  cash_cents: number;
  labor_minutes: number;
  labor_rate_cents: number | null;
  in_kind_cents: number;
}): { labor_cents: number; loaded_cents: number } {
  if (input.labor_minutes > 0 && input.labor_rate_cents === null) {
    throw new RangeError('labor minutes need a labor rate');
  }
  const labor_cents = Number((BigInt(input.labor_minutes) * BigInt(input.labor_rate_cents ?? 0) + 30n) / 60n);
  return { labor_cents, loaded_cents: input.cash_cents + labor_cents + input.in_kind_cents };
}

export function costPartsOf(entry: CostEntry): CostParts {
  const { labor_cents } = loadedCost({ ...entry, labor_rate_cents: entry.labor_rate_cents_snapshot });
  return { cash_cents: entry.cash_cents, labor_cents, in_kind_cents: entry.in_kind_cents };
}

export function loadedCentsOf(parts: CostParts): number {
  return parts.cash_cents + parts.labor_cents + parts.in_kind_cents;
}

export function sumCostParts(items: readonly CostParts[]): CostParts {
  return items.reduce(
    (sum, item) => ({
      cash_cents: sum.cash_cents + item.cash_cents,
      labor_cents: sum.labor_cents + item.labor_cents,
      in_kind_cents: sum.in_kind_cents + item.in_kind_cents,
    }),
    ZERO_COST,
  );
}

/**
 * What a preset still contributes once `carved` is known: max(0, preset - carved) on loaded cents.
 * A part that was carved by more than it holds leaves the others too high; that excess comes out of
 * in-kind first, then labor, then cash.
 */
export function carveResidual(preset: CostParts, carved: CostParts): CostParts {
  const cash = Math.max(0, preset.cash_cents - carved.cash_cents);
  const labor = Math.max(0, preset.labor_cents - carved.labor_cents);
  const inKind = Math.max(0, preset.in_kind_cents - carved.in_kind_cents);
  const residual = Math.max(0, loadedCentsOf(preset) - loadedCentsOf(carved));

  const cash_cents = Math.min(cash, residual);
  const labor_cents = Math.min(labor, residual - cash_cents);
  return { cash_cents, labor_cents, in_kind_cents: Math.min(inKind, residual - cash_cents - labor_cents) };
}

export function periodContains(outer: Period, inner: Period): boolean {
  return outer.period_start <= inner.period_start && inner.period_end <= outer.period_end;
}

export function periodsOverlap(a: Period, b: Period): boolean {
  return a.period_start <= b.period_end && b.period_start <= a.period_end;
}

export function periodLengthMs(period: Period): number {
  return Date.parse(period.period_end) - Date.parse(period.period_start);
}
