// Local declaration: jstat ships no types and none are published on npm (V3 §1).
//
// The package is a CommonJS bundle whose module.exports is the jStat function itself, with every
// distribution attached as a property. ESM importers therefore get it as the default export and
// there are no named exports: `import jStat from 'jstat'`.
declare module 'jstat' {
  interface ContinuousDistribution<Params extends readonly number[]> {
    cdf(x: number, ...params: Params): number;
    inv(p: number, ...params: Params): number;
  }

  interface JStat {
    /** Regularised incomplete beta I_x(a, b). Returns `false`, not NaN, when x is outside [0, 1]. */
    ibeta(x: number, a: number, b: number): number | false;
    /** Inverse of ibeta in x. */
    ibetainv(p: number, a: number, b: number): number;
    beta: ContinuousDistribution<[alpha: number, beta: number]>;
    binomial: {
      pdf(k: number, n: number, p: number): number;
      cdf(k: number, n: number, p: number): number;
    };
    normal: ContinuousDistribution<[mean: number, std: number]>;
    chisquare: Pick<ContinuousDistribution<[dof: number]>, 'cdf'>;
    studentt: Pick<ContinuousDistribution<[dof: number]>, 'inv'>;
  }

  const jStat: JStat;
  export default jStat;
}
