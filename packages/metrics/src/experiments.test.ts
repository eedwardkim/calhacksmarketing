import { describe, expect, it } from 'vitest';
import {
  aaFalsePositiveCheck,
  assertHoldoutPct,
  clopperPearsonInterval,
  designEffect,
  effectiveSampleSize,
  meanInterval,
  proportionInterval,
  randomizationInference,
  sampleRatioMismatch,
} from './experiments';
import { jStat } from './jstat';

describe('design effect', () => {
  it('is 1 + (m - 1) * rho and divides the sample size', () => {
    expect(designEffect(20, 0.05)).toBeCloseTo(1.95, 12);
    expect(effectiveSampleSize(390, 20, 0.05)).toBeCloseTo(200, 10);
  });

  it('changes nothing for single units or uncorrelated clusters, and leaves one unit per fully correlated cluster', () => {
    expect(designEffect(1, 0.5)).toBe(1);
    expect(designEffect(20, 0)).toBe(1);
    expect(effectiveSampleSize(100, 20, 1)).toBe(5);
  });

  it('validates its arguments', () => {
    expect(() => designEffect(0.9, 0.1)).toThrow(RangeError);
    expect(() => designEffect(2, -0.1)).toThrow(RangeError);
    expect(() => designEffect(2, 1.1)).toThrow(RangeError);
    expect(() => designEffect(Number.NaN, 0.1)).toThrow(RangeError);
    expect(() => effectiveSampleSize(0, 2, 0.1)).toThrow(RangeError);
  });
});

describe('clopperPearsonInterval', () => {
  it('has a closed form at both ends', () => {
    // The outer limit solves (1 - p)^10 = 0.025.
    const limit = 1 - 0.025 ** (1 / 10);
    expect(clopperPearsonInterval(0, 10, 0.95)).toEqual({ lower: 0, upper: expect.closeTo(limit, 8) as number });
    expect(clopperPearsonInterval(10, 10, 0.95)).toEqual({ lower: expect.closeTo(1 - limit, 8) as number, upper: 1 });
  });

  it.each([
    [1, 10, 0.95],
    [5, 10, 0.95],
    [9, 10, 0.9],
    [37, 240, 0.99],
    [500, 1000, 0.95],
  ])('cuts off equal binomial tails for %i of %i at %f', (k, n, confidence) => {
    const { lower, upper } = clopperPearsonInterval(k, n, confidence);
    const tail = (1 - confidence) / 2;
    expect(1 - jStat.binomial.cdf(k - 1, n, lower)).toBeCloseTo(tail, 7);
    expect(jStat.binomial.cdf(k, n, upper)).toBeCloseTo(tail, 7);
    expect(lower).toBeCloseTo(jStat.beta.inv(tail, k, n - k + 1), 10);
    expect(upper).toBeCloseTo(jStat.beta.inv(1 - tail, k + 1, n - k), 10);
  });

  it('validates its arguments', () => {
    expect(() => clopperPearsonInterval(-1, 10, 0.95)).toThrow(RangeError);
    expect(() => clopperPearsonInterval(11, 10, 0.95)).toThrow(RangeError);
    expect(() => clopperPearsonInterval(1.5, 10, 0.95)).toThrow(RangeError);
    expect(() => clopperPearsonInterval(0, 0, 0.95)).toThrow(RangeError);
    expect(() => clopperPearsonInterval(1, 10, 1)).toThrow(RangeError);
    expect(() => clopperPearsonInterval(1, 10, 0)).toThrow(RangeError);
  });
});

describe('proportionInterval', () => {
  const Z2 = 1.959963984540054 ** 2;

  it('is the Wilson score interval', () => {
    // At p = 1/2 the margin simplifies to z / (2 * sqrt(n + z^2)).
    const margin = Math.sqrt(Z2) / (2 * Math.sqrt(10 + Z2));
    const { lower, upper } = proportionInterval(5, 10, 0.95);
    expect(lower).toBeCloseTo(0.5 - margin, 8);
    expect(upper).toBeCloseTo(0.5 + margin, 8);
    // Without successes the upper limit is z^2 / (n + z^2).
    const empty = proportionInterval(0, 10, 0.95);
    expect(empty.lower).toBeCloseTo(0, 12);
    expect(empty.upper).toBeCloseTo(Z2 / (10 + Z2), 8);
  });

  it('widens when both counts are divided by a design effect', () => {
    const margin = Math.sqrt(Z2) / (2 * Math.sqrt(12.5 + Z2));
    expect(proportionInterval(6.25, 12.5, 0.95).upper).toBeCloseTo(0.5 + margin, 8);
  });

  it('validates its arguments', () => {
    expect(() => proportionInterval(1, 0, 0.95)).toThrow(RangeError);
    expect(() => proportionInterval(3, 2, 0.95)).toThrow(RangeError);
    expect(() => proportionInterval(1, 2, 95)).toThrow(RangeError);
  });
});

describe('meanInterval', () => {
  it('uses the t quantile with n - 1 degrees of freedom', () => {
    // Mean 3, variance 2.5, standard error sqrt(0.5), t(0.975; 4) = 2.7764451052.
    const { lower, upper } = meanInterval([1, 2, 3, 4, 5], 0.95);
    expect(upper).toBeCloseTo(3 + 2.7764451052 * Math.sqrt(0.5), 7);
    expect(lower).toBeCloseTo(3 - 2.7764451052 * Math.sqrt(0.5), 7);
    expect(meanInterval([4, 4, 4], 0.95)).toEqual({ lower: 4, upper: 4 });
  });

  it('validates its arguments', () => {
    expect(() => meanInterval([1], 0.95)).toThrow(RangeError);
    expect(() => meanInterval([1, Number.NaN], 0.95)).toThrow(RangeError);
  });
});

describe('jStat cross-checks', () => {
  it('inverts its own distributions', () => {
    for (const p of [0.001, 0.025, 0.3, 0.5, 0.975, 0.9995]) {
      expect(jStat.normal.cdf(jStat.normal.inv(p, 0, 1), 0, 1)).toBeCloseTo(p, 8);
      expect(jStat.ibeta(jStat.ibetainv(p, 3.5, 12), 3.5, 12)).toBeCloseTo(p, 8);
    }
  });

  it('matches tabulated t quantiles', () => {
    expect(jStat.studentt.inv(0.975, 1)).toBeCloseTo(12.7062, 4);
    expect(jStat.studentt.inv(0.975, 30)).toBeCloseTo(2.0423, 4);
    expect(jStat.studentt.inv(0.995, 5)).toBeCloseTo(4.0321, 4);
  });
});

describe('sampleRatioMismatch', () => {
  it('compares counts with weights of any scale', () => {
    const even = { chi_square: 0, degrees_of_freedom: 1, p_value: 1, mismatch: false };
    expect(sampleRatioMismatch([500, 500], [1, 1])).toEqual(even);
    expect(sampleRatioMismatch([900, 100], [90, 10])).toEqual(even);
  });

  it('has a closed form for three arms', () => {
    // Expected 20 each: 100/20 + 0 + 100/20 = 10. With two degrees of freedom p = exp(-5).
    const result = sampleRatioMismatch([10, 20, 30], [1, 1, 1]);
    expect(result.chi_square).toBeCloseTo(10, 10);
    expect(result.degrees_of_freedom).toBe(2);
    expect(result.p_value).toBeCloseTo(Math.exp(-5), 10);
    expect(result.mismatch).toBe(false);
    expect(sampleRatioMismatch([10, 20, 30], [1, 1, 1], 0.01).mismatch).toBe(true);
    expect(sampleRatioMismatch([10, 20, 30], [1, 1, 1], result.p_value).mismatch).toBe(true);
  });

  it('agrees with the squared normal test for two arms', () => {
    // z = (5120 - 5000) / 50 = 2.4
    const { chi_square, p_value } = sampleRatioMismatch([5120, 4880], [1, 1]);
    expect(chi_square).toBeCloseTo(2.4 ** 2, 10);
    expect(p_value).toBeCloseTo(2 * (1 - jStat.normal.cdf(2.4, 0, 1)), 8);
  });

  it('flags a mismatch at p = 0.001, which is a chi-square of 10.828', () => {
    expect(sampleRatioMismatch([5164, 4836], [1, 1])).toMatchObject({ mismatch: false }); // 10.758
    expect(sampleRatioMismatch([5165, 4835], [1, 1])).toMatchObject({ mismatch: true }); // 10.890
    expect(sampleRatioMismatch([1_000_000, 0], [1, 1])).toMatchObject({ p_value: 0, mismatch: true });
  });

  it('validates its arguments', () => {
    expect(() => sampleRatioMismatch([1], [1])).toThrow(RangeError);
    expect(() => sampleRatioMismatch([1, 2], [1])).toThrow(RangeError);
    expect(() => sampleRatioMismatch([1, -2], [1, 1])).toThrow(RangeError);
    expect(() => sampleRatioMismatch([1, 2], [1, 0])).toThrow(RangeError);
    expect(() => sampleRatioMismatch([0, 0], [1, 1])).toThrow(RangeError);
    expect(() => sampleRatioMismatch([1, 2], [1, 1], 1)).toThrow(RangeError);
  });
});

describe('aaFalsePositiveCheck', () => {
  const pValues = (rejected: number) => Array.from({ length: 1000 }, (_, i) => (i < rejected ? 0.01 : 0.5));

  it('accepts a rate near alpha and rejects one that is too high or too low', () => {
    expect(aaFalsePositiveCheck(pValues(50), 0.05)).toMatchObject({ false_positives: 50, rate: 0.05, ok: true });
    expect(aaFalsePositiveCheck(pValues(100), 0.05)).toMatchObject({ false_positives: 100, rate: 0.1, ok: false });
    expect(aaFalsePositiveCheck(pValues(0), 0.05)).toMatchObject({ false_positives: 0, ok: false });
    expect(aaFalsePositiveCheck(pValues(50), 0.05).interval).toEqual(clopperPearsonInterval(50, 1000, 0.95));
  });

  it('counts a p-value equal to alpha as a rejection', () => {
    expect(aaFalsePositiveCheck([0.05, 0.0501], 0.05).false_positives).toBe(1);
  });

  it('validates its arguments', () => {
    expect(() => aaFalsePositiveCheck([], 0.05)).toThrow(RangeError);
    expect(() => aaFalsePositiveCheck([1.2], 0.05)).toThrow(RangeError);
    expect(() => aaFalsePositiveCheck([0.5], 0)).toThrow(RangeError);
  });
});

describe('randomizationInference', () => {
  it('approaches the exact permutation p-value', () => {
    // 2 of the 20 ways to choose 3 of 6 are as extreme: {3,4,5} and {0,1,2}.
    const input = { treatment: [3, 4, 5], control: [0, 1, 2], iterations: 20_000, seed: 7 };
    const result = randomizationInference(input);
    expect(result.difference).toBe(3);
    expect(Math.abs(result.p_value - 0.1)).toBeLessThan(0.01);
    expect(randomizationInference(input)).toEqual(result);
    expect(randomizationInference({ ...input, seed: 8 }).p_value).not.toBe(result.p_value);
  });

  it('is two-sided', () => {
    const { difference, p_value } = randomizationInference({
      treatment: [0, 1, 2],
      control: [3, 4, 5],
      iterations: 20_000,
      seed: 7,
    });
    expect(difference).toBe(-3);
    expect(Math.abs(p_value - 0.1)).toBeLessThan(0.01);
  });

  it('recognises ties that differ only in floating-point noise', () => {
    const run = (scale: number) =>
      randomizationInference({
        treatment: [1, 3, 6, 8].map((value) => value * scale),
        control: [2, 4, 5, 9].map((value) => value * scale),
        iterations: 20_000,
        seed: 7,
      }).p_value;
    // Only the 6 of 70 splits into equal sums of 19 are less extreme.
    expect(Math.abs(run(1) - 64 / 70)).toBeLessThan(0.01);
    expect(run(0.1)).toBe(run(1));
  });

  it('never reports a p-value of zero', () => {
    const treatment = Array.from({ length: 30 }, () => 1);
    const control = Array.from({ length: 30 }, () => 0);
    expect(randomizationInference({ treatment, control, iterations: 999, seed: 1 }).p_value).toBe(0.001);
    expect(randomizationInference({ treatment: control, control, iterations: 999, seed: 1 })).toEqual({ difference: 0, p_value: 1 });
  });

  it('leaves its input alone and validates it', () => {
    const treatment = Object.freeze([3, 4, 5]);
    const valid = { treatment, control: [0, 1], iterations: 10, seed: 1 };
    expect(() => randomizationInference(valid)).not.toThrow();
    expect(() => randomizationInference({ ...valid, control: [] })).toThrow(RangeError);
    expect(() => randomizationInference({ ...valid, control: [Number.NaN] })).toThrow(RangeError);
    expect(() => randomizationInference({ ...valid, iterations: 0 })).toThrow(RangeError);
    expect(() => randomizationInference({ ...valid, seed: 0.5 })).toThrow(RangeError);
  });
});

describe('assertHoldoutPct', () => {
  it('allows whole percentages up to 20', () => {
    for (const pct of [0, 20]) expect(() => assertHoldoutPct(pct)).not.toThrow();
    for (const pct of [-1, 21, 12.5, Number.NaN]) expect(() => assertHoldoutPct(pct)).toThrow(RangeError);
  });
});
