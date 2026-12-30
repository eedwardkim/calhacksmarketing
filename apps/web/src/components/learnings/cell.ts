import type { SuppressedRow } from '@waggle/contracts/domain';
import type { WithheldReason } from '../overview/withheld';

/** A number of an aggregate table, or why the table leaves it out. */
export type Cell = { count: number } | { count: null; withheld: WithheldReason };

export function cellOf(row: SuppressedRow, metric: string): Cell {
  return row.suppressed ? { count: null, withheld: row.reason } : { count: row.metrics[metric] ?? 0 };
}
