import type { MetricsEnginePort } from '@waggle/contracts';
import { computeCostBreakdown } from './cost';
import { computeReconciliation } from './reconciliation';
import { applySuppression } from './suppression';
import { computeWarmth } from './warmth';

export * from './clicks';
export * from './cohorts';
export * from './cost';
export * from './experiments';
export * from './provenance';
export * from './reconciliation';
export * from './strip';
export * from './suppression';
export * from './warmth';

/** Pure calculations over caller-supplied rows (V3 §9.3), nothing to inject. */
export type MetricsEnginePortDeps = Readonly<Record<string, never>>;

export function createMetricsEnginePort(_deps: MetricsEnginePortDeps = {}): MetricsEnginePort {
  return { computeCostBreakdown, computeWarmth, computeReconciliation, applySuppression };
}
