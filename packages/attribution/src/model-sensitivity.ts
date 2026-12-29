import { MODEL_SENSITIVE_MIN_SUBJECTS, MODEL_SENSITIVE_REL_DELTA } from '@waggle/contracts/constants';

interface SensitivityRow {
  key: string;
  /** Conversions, not micros. */
  first_touch: number;
  /** Conversions, not micros. */
  last_touch: number;
}

/**
 * Marks the rows whose reading depends on the attribution view (V3 §6): first and last touch differ
 * materially, or they rank the row differently against another one.
 */
export function evaluateModelSensitivity(rows: readonly SensitivityRow[]): Map<string, boolean> {
  return new Map(
    rows.map((row) => [row.key, differsMaterially(row) || rows.some((other) => isRankFlip(row, other))]),
  );
}

function differsMaterially({ first_touch, last_touch }: SensitivityRow): boolean {
  const max = Math.max(first_touch, last_touch);
  // Keep this form: 28 against 35 is exactly 0.2 here, but 1 - 28 / 35 falls just short of it.
  return max >= MODEL_SENSITIVE_MIN_SUBJECTS && Math.abs(first_touch - last_touch) / max >= MODEL_SENSITIVE_REL_DELTA;
}

/** A tie in either view is not a flip. */
function isRankFlip(a: SensitivityRow, b: SensitivityRow): boolean {
  return (a.first_touch - b.first_touch) * (a.last_touch - b.last_touch) < 0;
}
