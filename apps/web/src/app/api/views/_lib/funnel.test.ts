import { FunnelStepSchema } from '@waggle/contracts/dtos';
import { describe, expect, it } from 'vitest';
import { buildFunnel } from './funnel';
import type { StageRow } from './program';

const stageOf = (key: string, position: number) => ({ key, label: `Label ${key}`, position }) as StageRow;
const funnel = (...counts: (number | null)[]) => {
  const steps = buildFunnel(counts.map((_, i) => stageOf(`s${i}`, i)), (stage) => counts[stage.position] ?? null, ['first_party']);
  return steps.map((step) => FunnelStepSchema.parse(step));
};

describe('buildFunnel', () => {
  it.each([
    { name: 'divides each step by the one before it', counts: [200, 50, 10], rates: [null, 0.25, 0.2] },
    { name: 'keeps a measured zero and has no rate after it', counts: [40, 0, 3], rates: [null, 0, null] },
    { name: 'has no rate for a step without a count, nor for the one after it', counts: [40, null, 20, 10], rates: [null, null, null, 0.5] },
    { name: 'allows more conversions than in the step before, for a repeatable stage', counts: [10, 15], rates: [null, 1.5] },
  ])('$name', ({ counts, rates }) => {
    const steps = funnel(...counts);
    expect(steps.map((step) => step.count)).toEqual(counts);
    expect(steps.map((step) => step.rate_from_previous)).toEqual(rates);
  });

  it('keeps key, label, position and order of the stages', () => {
    expect(funnel(2, 1)).toMatchObject([
      { stage_key: 's0', label: 'Label s0', position: 0 },
      { stage_key: 's1', label: 'Label s1', position: 1 },
    ]);
  });
});
