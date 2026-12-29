import { ReconciliationResultSchema } from '@waggle/contracts';
import { describe, expect, it } from 'vitest';
import { computeReconciliation, reconcileStages } from './reconciliation';

describe('computeReconciliation', () => {
  it.each([
    [0, 0, 'ok', 0],
    [100, 100, 'ok', 0],
    [100, 99, 'ok', 1],
    [99, 100, 'ok', 1],
    [1000, 989, 'warn', 1.1],
    [100, 95, 'warn', 5],
    [1000, 949, 'hide', 5.1],
    [949, 1000, 'hide', 5.1],
    [0, 5, 'hide', 100],
    [5, 0, 'hide', 100],
  ] as const)('origin %i against core %i is %s at %f percent', (origin, core, status, pct) => {
    const result = computeReconciliation(origin, core);
    expect(result).toEqual({ status, origin_active: origin, core_active: core, delta_pct: expect.closeTo(pct, 10) as number });
    expect(ReconciliationResultSchema.safeParse(result).success).toBe(true);
  });
});

describe('reconcileStages', () => {
  const stage = (stage_key: string, origin_active: number | null, core_active: number) => ({ stage_key, origin_active, core_active });

  it('surfaces the largest gap', () => {
    const { stages, worst } = reconcileStages([stage('a', null, 7), stage('b', 100, 98), stage('c', 100, 90), stage('d', 50, 45)]);
    expect(stages.map(({ stage_key, result }) => [stage_key, result.status])).toEqual([
      ['a', 'unavailable'],
      ['b', 'warn'],
      ['c', 'hide'],
      ['d', 'hide'],
    ]);
    expect(stages[0]?.result).toEqual({ status: 'unavailable', origin_active: null, core_active: 7, delta_pct: null });
    expect(worst?.stage_key).toBe('c'); // d has the same 10 percent, but comes later
  });

  it('prefers any measured stage over an unavailable one', () => {
    expect(reconcileStages([stage('a', null, 7), stage('b', 0, 0)]).worst?.stage_key).toBe('b');
    expect(reconcileStages([stage('a', null, 7), stage('b', null, 9)]).worst?.stage_key).toBe('a');
    expect(reconcileStages([])).toEqual({ stages: [], worst: null });
  });
});
