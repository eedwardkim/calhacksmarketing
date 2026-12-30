import { REMINDER_HOLDOUT_MAX_PCT } from '@waggle/contracts';
import { jStat } from './jstat';

// Statistics for declared-unit experiments (V3 §6, Phase 4).

export interface Interval {
  lower: number;
  upper: number;
}

/** 1 + (m - 1)ρ for clusters of average size m with intra-cluster correlation ρ. */
export function designEffect(m: number, rho: number): number {
  assertRange(m >= 1 && Number.isFinite(m), 'cluster size must be at least 1');
  assertRange(rho >= 0 && rho <= 1, 'intra-cluster correlation must be between 0 and 1');
  return 1 + (m - 1) * rho;
}

export function effectiveSampleSize(n: number, m: number, rho: number): number {
  assertRange(n > 0 && Number.isFinite(n), 'sample size must be positive');
  return n / designEffect(m, rho);
}

/** Exact binomial interval. Conservative: it covers the true rate at least as often as `confidence` says. */
export function clopperPearsonInterval(successes: number, n: number, confidence: number): Interval {
  assertRange(Number.isSafeInteger(n) && n > 0, 'sample size must be a positive integer');
  assertRange(Number.isSafeInteger(successes) && successes >= 0 && successes <= n, 'successes must be an integer from 0 to n');
  const tail = tailOf(confidence);
  return {
    lower: successes === 0 ? 0 : jStat.ibetainv(tail, successes, n - successes + 1),
    upper: successes === n ? 1 : jStat.ibetainv(1 - tail, successes + 1, n - successes),
  };
}

/** Wilson score interval. Takes fractions, so that both counts can be divided by a design effect first. */
export function proportionInterval(successes: number, n: number, confidence: number): Interval {
  assertRange(n > 0 && Number.isFinite(n), 'sample size must be positive');
  assertRange(successes >= 0 && successes <= n, 'successes must be between 0 and n');
  const z = jStat.normal.inv(1 - tailOf(confidence), 0, 1);
  const p = successes / n;
  const scale = 1 + z ** 2 / n;
  const centre = (p + z ** 2 / (2 * n)) / scale;
  const margin = (z / scale) * Math.sqrt((p * (1 - p)) / n + z ** 2 / (4 * n ** 2));
  return { lower: Math.max(0, centre - margin), upper: Math.min(1, centre + margin) };
}

export function meanInterval(values: readonly number[], confidence: number): Interval {
  assertRange(values.length >= 2 && values.every(Number.isFinite), 'at least two finite values are needed');
  const n = values.length;
  const mean = meanOf(values);
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1);
  const margin = jStat.studentt.inv(1 - tailOf(confidence), n - 1) * Math.sqrt(variance / n);
  return { lower: mean - margin, upper: mean + margin };
}

/** Chi-square goodness of fit. A mismatch means the assignment is broken, so no result may be read. */
export function sampleRatioMismatch(
  observed: readonly number[],
  expectedWeights: readonly number[],
  alpha = 0.001,
): { chi_square: number; degrees_of_freedom: number; p_value: number; mismatch: boolean } {
  assertRange(observed.length >= 2 && observed.length === expectedWeights.length, 'every arm needs a count and a weight');
  assertRange(observed.every((count) => Number.isSafeInteger(count) && count >= 0), 'counts must be non-negative integers');
  assertRange(expectedWeights.every((weight) => weight > 0 && Number.isFinite(weight)), 'weights must be positive');
  assertOpenUnit(alpha, 'alpha');
  const total = sumOf(observed);
  assertRange(total > 0, 'at least one unit must be assigned');

  const totalWeight = sumOf(expectedWeights);
  const chi_square = sumOf(
    expectedWeights.map((weight, i) => {
      const expected = (total * weight) / totalWeight;
      return ((observed[i] ?? 0) - expected) ** 2 / expected;
    }),
  );
  const degrees_of_freedom = observed.length - 1;
  const p_value = 1 - jStat.chisquare.cdf(chi_square, degrees_of_freedom);
  return { chi_square, degrees_of_freedom, p_value, mismatch: p_value <= alpha };
}

const AA_CONFIDENCE = 0.95;

/** A/A runs must reject at about `alpha`: the exact interval around the observed rate has to contain it. */
export function aaFalsePositiveCheck(
  pValues: readonly number[],
  alpha: number,
): { false_positives: number; rate: number; interval: Interval; ok: boolean } {
  assertRange(pValues.length > 0 && pValues.every((p) => p >= 0 && p <= 1), 'p-values must be between 0 and 1');
  assertOpenUnit(alpha, 'alpha');
  const false_positives = pValues.filter((p) => p <= alpha).length;
  const interval = clopperPearsonInterval(false_positives, pValues.length, AA_CONFIDENCE);
  return {
    false_positives,
    rate: false_positives / pValues.length,
    interval,
    ok: interval.lower <= alpha && alpha <= interval.upper,
  };
}

/**
 * Two-sided permutation test on the difference in means. Pass one value per randomized unit: values
 * below the declared unit (visits of a person, people of a cluster) would understate the p-value.
 */
export function randomizationInference(input: {
  treatment: readonly number[];
  control: readonly number[];
  iterations: number;
  seed: number;
}): { difference: number; p_value: number } {
  const { treatment, control, iterations } = input;
  const pooled = [...treatment, ...control];
  assertRange(treatment.length > 0 && control.length > 0 && pooled.every(Number.isFinite), 'both arms need finite values');
  assertRange(Number.isSafeInteger(iterations) && iterations > 0, 'iterations must be a positive integer');
  assertRange(Number.isSafeInteger(input.seed), 'seed must be an integer');

  const difference = meanOf(treatment) - meanOf(control);
  // The same values added in another order can differ in the last bits. Without slack, ties would be lost.
  const slack = 1e-10 * pooled.reduce((largest, value) => Math.max(largest, Math.abs(value)), 0);
  const random = mulberry32(input.seed);
  let extreme = 0;
  for (let i = 0; i < iterations; i++) {
    shuffle(pooled, random);
    const permuted = meanOf(pooled.slice(0, treatment.length)) - meanOf(pooled.slice(treatment.length));
    if (Math.abs(permuted) >= Math.abs(difference) - slack) extreme += 1;
  }
  return { difference, p_value: (1 + extreme) / (1 + iterations) };
}

export function assertHoldoutPct(pct: number): void {
  assertRange(
    Number.isInteger(pct) && pct >= 0 && pct <= REMINDER_HOLDOUT_MAX_PCT,
    `holdout must be a whole percentage from 0 to ${REMINDER_HOLDOUT_MAX_PCT}`,
  );
}

function tailOf(confidence: number): number {
  assertOpenUnit(confidence, 'confidence');
  return (1 - confidence) / 2;
}

function assertOpenUnit(value: number, name: string): void {
  assertRange(value > 0 && value < 1, `${name} must be between 0 and 1, both excluded`);
}

function assertRange(ok: boolean, message: string): void {
  if (!ok) throw new RangeError(message);
}

function sumOf(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0);
}

function meanOf(values: readonly number[]): number {
  return sumOf(values) / values.length;
}

/** Fisher-Yates, in place. */
function shuffle(values: number[], random: () => number): void {
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [values[i], values[j]] = [values[j] as number, values[i] as number];
  }
}

/** Small seeded generator, so that a published p-value can be reproduced. Not for anything secret. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}
