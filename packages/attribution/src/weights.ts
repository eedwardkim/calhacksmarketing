import { CREDIT_TOTAL_MICROS } from '@waggle/contracts/constants';
import type { AttributionView } from '@waggle/contracts/enums';

const HALF_LIFE_MICROS = 604_800_000_000; // 7 days

/**
 * Weights of the credited touches, oldest first (V3 §6).
 *
 * @param agesMicros time from each touch to the conversion; the single-touch views pass exactly one
 */
export function viewWeights(view: AttributionView, agesMicros: readonly number[]): number[] {
  switch (view) {
    case 'first_touch':
    case 'last_touch':
    case 'linear':
      return agesMicros.map(() => 1 / agesMicros.length);
    case 'position_40_20_40':
      return positionWeights(agesMicros.length);
    case 'time_decay_7d': {
      const raw = agesMicros.map((age) => 2 ** -(age / HALF_LIFE_MICROS));
      const total = raw.reduce((sum, value) => sum + value, 0);
      return raw.map((value) => value / total);
    }
  }
}

function positionWeights(n: number): number[] {
  if (n === 1) return [1];
  if (n === 2) return [0.5, 0.5];
  return [0.4, ...Array.from({ length: n - 2 }, () => 0.2 / (n - 2)), 0.4];
}

/**
 * Largest-remainder rounding to exactly CREDIT_TOTAL_MICROS. The weights must be in (arrived_at, id)
 * order, because that order breaks ties between equal remainders.
 */
export function allocateMicros(weights: readonly number[]): number[] {
  const shares = weights.map((weight, index) => {
    const exact = weight * CREDIT_TOTAL_MICROS;
    const micros = Math.floor(exact);
    return { index, micros, fraction: exact - micros };
  });
  const missing = CREDIT_TOTAL_MICROS - sumMicros(shares);
  const byFraction = [...shares].sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (const share of byFraction.slice(0, missing)) share.micros += 1;

  const total = sumMicros(shares);
  if (total !== CREDIT_TOTAL_MICROS) {
    throw new Error(`attribution credits sum to ${total} micros, expected ${CREDIT_TOTAL_MICROS}`);
  }
  return shares.map((share) => share.micros);
}

function sumMicros(shares: readonly { micros: number }[]): number {
  return shares.reduce((sum, share) => sum + share.micros, 0);
}
