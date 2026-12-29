import type { CanonicalAggregateRow, CanonicalAggregateTable, SuppressedTable } from '@waggle/contracts';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { applySuppression } from './suppression';

const MIN_N = 10;

const row = (row_key: string, sample_n: number, metrics: Record<string, number | null> = {}): CanonicalAggregateRow => ({
  row_key,
  label: row_key.toUpperCase(),
  sample_n,
  metrics,
  provenance: ['first_party'],
});

function table(rows: CanonicalAggregateRow[], total: CanonicalAggregateRow | null): CanonicalAggregateTable {
  return { dimension: 'source_bucket', metric_keys: Object.keys(rows[0]?.metrics ?? {}), rows, total };
}

/** Reasons in row order, then the total: null is visible. */
const reasons = (result: SuppressedTable) =>
  [...result.rows, ...(result.total ? [result.total] : [])].map((item) => (item.suppressed ? item.reason : null));

describe('applySuppression', () => {
  it('hides rows and totals below the threshold, zero included', () => {
    const rows = [row('a', 9), row('b', 10), row('c', 0)];
    expect(reasons(applySuppression(table(rows, null), MIN_N))).toEqual(['small_sample', null, 'small_sample']);
    expect(reasons(applySuppression(table([row('a', 4), row('b', 5)], row('total', 9)), MIN_N))).toEqual([
      'small_sample',
      'small_sample',
      'small_sample',
    ]);
  });

  it('hides whole rows and leaves the others and the input as they were', () => {
    const input = table([row('b', 40, { goals: 4 }), row('a', 9, { goals: 1 })], null);
    const before = structuredClone(input);
    expect(applySuppression(input, MIN_N)).toEqual({
      dimension: 'source_bucket',
      metric_keys: ['goals'],
      min_n: MIN_N,
      rows: [
        { ...row('b', 40, { goals: 4 }), suppressed: false },
        {
          suppressed: true,
          reason: 'small_sample',
          row_key: 'a',
          label: 'A',
          sample_n: null,
          metrics: { goals: null },
          provenance: ['first_party'],
        },
      ],
      total: null,
    });
    expect(input).toEqual(before);
  });

  it('changes nothing when every row is large enough', () => {
    expect(reasons(applySuppression(table([row('a', 10), row('b', 11)], row('total', 21)), MIN_N))).toEqual([null, null, null]);
  });

  it('protects a single hidden row with the smallest visible one, ties by row_key', () => {
    const rows = [row('d', 30), row('c', 12), row('b', 12), row('a', 5)];
    expect(reasons(applySuppression(table(rows, row('total', 59)), MIN_N))).toEqual([
      null,
      null,
      'complementary',
      'small_sample',
      null,
    ]);
  });

  it('needs no second row when two are hidden already or the hidden one is empty', () => {
    expect(reasons(applySuppression(table([row('a', 5), row('b', 6), row('c', 30)], row('total', 41)), MIN_N))).toEqual([
      'small_sample',
      'small_sample',
      null,
      null,
    ]);
    expect(reasons(applySuppression(table([row('a', 0), row('b', 30)], row('total', 30)), MIN_N))).toEqual([
      'small_sample',
      null,
      null,
    ]);
  });

  // a is small. b covers its sample size, but then b is the only hidden row with reminders, so c follows.
  const cascade = table(
    [
      row('a', 5, { goals: 2, reminders: 0 }),
      row('b', 12, { goals: 3, reminders: 4 }),
      row('c', 20, { goals: 6, reminders: 9 }),
      row('d', 30, { goals: 7, reminders: 1 }),
    ],
    row('total', 67, { goals: 18, reminders: 14 }),
  );

  it('follows a new singleton into another metric', () => {
    expect(reasons(applySuppression(cascade, MIN_N))).toEqual(['small_sample', 'complementary', 'complementary', null, null]);
  });

  it('skips a metric without a total, because there is nothing to subtract from', () => {
    const withoutTotal = { ...cascade, total: row('total', 67, { goals: 18, reminders: null }) };
    expect(reasons(applySuppression(withoutTotal, MIN_N))).toEqual(['small_sample', 'complementary', null, null, null]);
  });

  it('hides the total when a single row holds all of a metric', () => {
    const rows = [row('a', 5, { goals: 3 }), row('b', 20, { goals: 0 }), row('c', 25, { goals: null })];
    expect(reasons(applySuppression(table(rows, row('total', 50, { goals: 3 })), MIN_N))).toEqual([
      'small_sample',
      'complementary', // covers the sample size of a
      null,
      'complementary',
    ]);
  });

  it('has nothing left to hide at its fixed point', () => {
    const first = applySuppression(cascade, MIN_N);
    // Starting with those rows hidden for their size must not hide another one.
    const hiddenKeys = new Set(first.rows.filter((item) => item.suppressed).map((item) => item.row_key));
    const again = applySuppression(
      { ...cascade, rows: cascade.rows.map((item) => (hiddenKeys.has(item.row_key) ? { ...item, sample_n: 1 } : item)) },
      MIN_N,
    );
    expect(again.rows.map((item) => item.suppressed)).toEqual(first.rows.map((item) => item.suppressed));
    expect(again.total?.suppressed).toBe(false);
  });

  it('never leaves a visible total with exactly one hidden contributor', () => {
    const METRICS = ['goals', 'reminders'];
    const value = fc.oneof(fc.constant(0), fc.constant(null), fc.integer({ min: 1, max: 20 }));
    const arbTable = fc
      .record({
        rows: fc.array(fc.tuple(fc.integer({ min: 0, max: 40 }), value, value), { maxLength: 8 }),
        nullTotal: fc.boolean(),
      })
      .map(({ rows, nullTotal }): CanonicalAggregateTable => {
        const sum = (column: 0 | 1 | 2) => rows.reduce((total, item) => total + (item[column] ?? 0), 0);
        return {
          dimension: 'source_bucket',
          metric_keys: METRICS,
          rows: rows.map(([n, goals, reminders], i) => row(`r${i}`, n, { goals, reminders })),
          total: row('total', sum(0), { goals: sum(1), reminders: nullTotal ? null : sum(2) }),
        };
      });
    fc.assert(
      fc.property(arbTable, (input) => {
        const result = applySuppression(input, MIN_N);
        expect(result.rows.map((item) => item.row_key)).toEqual(input.rows.map((item) => item.row_key));
        for (const item of result.rows) if (!item.suppressed) expect(item.sample_n).toBeGreaterThanOrEqual(MIN_N);
        const { total } = result;
        if (!total || total.suppressed) return;

        const hidden = input.rows.filter((_row, i) => result.rows[i]?.suppressed);
        const columns = [
          hidden.map((item) => item.sample_n),
          ...METRICS.filter((key) => total.metrics[key] !== null).map((key) => hidden.map((item) => item.metrics[key])),
        ];
        for (const column of columns) expect(column.filter(Boolean)).not.toHaveLength(1);
      }),
      { numRuns: 200 },
    );
  });
});
