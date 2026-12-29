import { describe, expect, it } from 'vitest';
import { allocateMicros, viewWeights } from './weights';

const DAY = 86_400_000_000;
const ages = (n: number) => Array.from({ length: n }, () => 0);
const micros = (...args: Parameters<typeof viewWeights>) => allocateMicros(viewWeights(...args));

describe('view weights', () => {
  it.each([
    [1, [1_000_000]],
    [2, [500_000, 500_000]],
    [3, [400_000, 200_000, 400_000]],
    [4, [400_000, 100_000, 100_000, 400_000]],
    [5, [400_000, 66_667, 66_667, 66_666, 400_000]],
  ])('position_40_20_40 with %i touches', (n, expected) => {
    expect(micros('position_40_20_40', ages(n))).toEqual(expected);
  });

  it.each([
    [1, [1_000_000]],
    [3, [333_334, 333_333, 333_333]],
    [6, [166_667, 166_667, 166_667, 166_667, 166_666, 166_666]],
    [7, [142_858, 142_857, 142_857, 142_857, 142_857, 142_857, 142_857]],
  ])('linear with %i touches', (n, expected) => {
    expect(micros('linear', ages(n))).toEqual(expected);
  });

  it('time_decay_7d halves the weight every 7 days', () => {
    expect(micros('time_decay_7d', [7 * DAY, 0])).toEqual([333_333, 666_667]);
    expect(micros('time_decay_7d', [14 * DAY, 7 * DAY, 0])).toEqual([142_857, 285_714, 571_429]);
    expect(micros('time_decay_7d', [60 * DAY])).toEqual([1_000_000]);
    expect(micros('time_decay_7d', [3 * DAY, 3 * DAY])).toEqual([500_000, 500_000]);
  });

  it.each(['first_touch', 'last_touch'] as const)('%s gives everything to its single touch', (view) => {
    expect(micros(view, [5 * DAY])).toEqual([1_000_000]);
  });
});

describe('allocateMicros', () => {
  it('gives the missing micros to the largest remainders, then to the earlier touch', () => {
    // 100000.2, 200000.6, 699999.2: one micro is missing and the second weight has the largest remainder.
    expect(allocateMicros([0.1000002, 0.2000006, 0.6999992])).toEqual([100_000, 200_001, 699_999]);
    // 0.5, 0.5: the remainders tie.
    expect(allocateMicros([0.2500005, 0.7499995])).toEqual([250_001, 749_999]);
  });

  it('keeps a vanishing weight at a plain zero', () => {
    const [vanishing, rest] = allocateMicros([1e-12, 1]);
    expect(Object.is(vanishing, 0)).toBe(true);
    expect(rest).toBe(1_000_000);
  });

  it.each([[[]], [[0.5]], [[0.7, 0.7]], [[Number.NaN]], [[Number.POSITIVE_INFINITY]]])(
    'throws when the weights %j do not add up to one',
    (weights) => {
      expect(() => allocateMicros(weights)).toThrow('expected 1000000');
    },
  );
});
