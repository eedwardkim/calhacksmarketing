import { describe, expect, it } from 'vitest';
import { jStat } from './jstat';

// Reference values: closed forms where they exist, otherwise standard statistical tables.
describe('jstat runtime matches src/types/jstat.d.ts', () => {
  it('computes the incomplete beta function and its inverse', () => {
    // I_x(2, 3) = 6x^2 - 8x^3 + 3x^4
    expect(jStat.ibeta(0.5, 2, 3)).toBeCloseTo(0.6875, 10);
    expect(jStat.ibetainv(0.6875, 2, 3)).toBeCloseTo(0.5, 8);
    expect(jStat.ibeta(1.5, 2, 3)).toBe(false);
  });

  it('computes the beta distribution', () => {
    expect(jStat.beta.cdf(0.25, 2, 3)).toBeCloseTo(0.26171875, 10);
    expect(jStat.beta.inv(0.26171875, 2, 3)).toBeCloseTo(0.25, 8);
    expect(jStat.beta.cdf(-1, 2, 3)).toBe(0);
    expect(jStat.beta.cdf(2, 2, 3)).toBe(1);
  });

  it('computes the binomial distribution', () => {
    expect(jStat.binomial.pdf(3, 10, 0.5)).toBeCloseTo(120 / 1024, 10);
    expect(jStat.binomial.cdf(3, 10, 0.5)).toBeCloseTo(176 / 1024, 8);
    expect(jStat.binomial.cdf(10, 10, 0.5)).toBe(1);
  });

  it('computes the normal distribution', () => {
    expect(jStat.normal.cdf(0, 0, 1)).toBeCloseTo(0.5, 10);
    expect(jStat.normal.cdf(1.959963984540054, 0, 1)).toBeCloseTo(0.975, 8);
    expect(jStat.normal.inv(0.975, 0, 1)).toBeCloseTo(1.959963984540054, 7);
    expect(jStat.normal.inv(0.975, 10, 2)).toBeCloseTo(13.919927969080108, 7);
  });

  it('computes Student t quantiles', () => {
    expect(jStat.studentt.inv(0.975, 10)).toBeCloseTo(2.2281388519649385, 7);
    expect(jStat.studentt.inv(0.5, 10)).toBeCloseTo(0, 7);
    // One degree of freedom is the Cauchy distribution: tan(pi * (p - 1/2)).
    expect(jStat.studentt.inv(0.75, 1)).toBeCloseTo(1, 6); // ibetainv stops iterating at 1e-8
  });

  it('computes the chi-square distribution', () => {
    // Two degrees of freedom are an exponential distribution: 1 - exp(-x / 2).
    expect(jStat.chisquare.cdf(10, 2)).toBeCloseTo(1 - Math.exp(-5), 10);
    expect(jStat.chisquare.cdf(0, 1)).toBe(0);
    expect(jStat.chisquare.cdf(1e6, 1)).toBe(1);
  });
});
