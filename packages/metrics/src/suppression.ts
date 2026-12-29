import type { CanonicalAggregateRow, CanonicalAggregateTable, SuppressedRow, SuppressedTable } from '@waggle/contracts';

type SuppressionReason = Extract<SuppressedRow, { suppressed: true }>['reason'];

/**
 * Hides small rows, then further rows until nothing hidden can be worked out as the total minus the
 * visible rows (V3 §6). Hiding a row for one column can leave another column with a single hidden value.
 */
export function applySuppression(table: CanonicalAggregateTable, minN: number): SuppressedTable {
  const { total } = table;
  const reasons = new Map<CanonicalAggregateRow, SuppressionReason>();
  for (const row of total ? [...table.rows, total] : table.rows) {
    if (row.sample_n < minN) reasons.set(row, 'small_sample');
  }

  while (total && !reasons.has(total)) {
    const exposed = visibleTotalColumns(total).find(
      (valueOf) => table.rows.filter((row) => reasons.has(row) && isNonZero(valueOf(row))).length === 1,
    );
    if (!exposed) break;
    // With no other contributor left to hide, the total itself has to go.
    const [cover = total] = table.rows.filter((row) => !reasons.has(row) && isNonZero(exposed(row))).sort(bySampleThenKey);
    reasons.set(cover, 'complementary');
  }

  const finish = (row: CanonicalAggregateRow): SuppressedRow => {
    const reason = reasons.get(row);
    return reason ? hide(row, reason, table.metric_keys) : { ...row, suppressed: false };
  };
  return {
    dimension: table.dimension,
    metric_keys: table.metric_keys,
    min_n: minN,
    rows: table.rows.map(finish),
    total: total && finish(total),
  };
}

type ColumnReader = (row: CanonicalAggregateRow) => number | null | undefined;

function visibleTotalColumns(total: CanonicalAggregateRow): ColumnReader[] {
  const metricKeys = Object.keys(total.metrics).filter((key) => total.metrics[key] !== null);
  return [(row) => row.sample_n, ...metricKeys.map((key): ColumnReader => (row) => row.metrics[key])];
}

/** A zero adds nothing to the total, so it neither gives another hidden value away nor protects it. */
function isNonZero(value: number | null | undefined): boolean {
  return value !== null && value !== undefined && value !== 0;
}

function bySampleThenKey(a: CanonicalAggregateRow, b: CanonicalAggregateRow): number {
  return a.sample_n - b.sample_n || (a.row_key < b.row_key ? -1 : 1);
}

function hide(row: CanonicalAggregateRow, reason: SuppressionReason, metricKeys: readonly string[]): SuppressedRow {
  return {
    suppressed: true,
    reason,
    row_key: row.row_key,
    label: row.label,
    sample_n: null,
    metrics: Object.fromEntries(metricKeys.map((key) => [key, null])),
    provenance: row.provenance,
  };
}
