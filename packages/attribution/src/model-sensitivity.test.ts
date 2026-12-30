import { describe, expect, it } from 'vitest';
import { evaluateModelSensitivity } from './model-sensitivity';

const row = (key: string, first_touch: number, last_touch: number) => ({ key, first_touch, last_touch });
const flags = (...rows: ReturnType<typeof row>[]) => Object.fromEntries(evaluateModelSensitivity(rows));

describe('evaluateModelSensitivity', () => {
  it.each([
    [28, 35, true], // 7 / 35 = 0.2
    [35, 28, true],
    [29, 35, false], // 6 / 35 = 0.171
    [12, 15, true], // both thresholds met exactly
    [15, 12, true],
    [13, 15, false], // 2 / 15 = 0.133
    [0, 15, true],
    [0, 14.999999, false],
    [11, 14, false], // 3 / 14 = 0.214, but fewer than 15 conversions
    [0, 0, false],
    [40, 40, false],
  ])('first %d against last %d on its own: %s', (first, last, expected) => {
    expect(flags(row('a', first, last))).toEqual({ a: expected });
  });

  it('marks both rows of a rank flip, whatever their size, and leaves the others alone', () => {
    expect(flags(row('a', 5, 3), row('b', 4, 4), row('c', 1, 1))).toEqual({ a: true, b: true, c: false });
  });

  it('does not treat a tie in one view as a flip', () => {
    expect(flags(row('a', 5, 5), row('b', 5, 4))).toEqual({ a: false, b: false });
    expect(flags(row('a', 5, 4), row('b', 4, 4))).toEqual({ a: false, b: false });
  });

  it('returns an empty map without rows', () => {
    expect(evaluateModelSensitivity([])).toEqual(new Map());
  });
});
