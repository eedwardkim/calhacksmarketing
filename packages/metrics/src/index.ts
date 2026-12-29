import { createUnimplementedPort, type MetricsEnginePort } from '@waggle/contracts';

/** Pure calculations over caller-supplied rows (V3 §9.3), nothing to inject. */
export type MetricsEnginePortDeps = Readonly<Record<string, never>>;

export function createMetricsEnginePort(_deps: MetricsEnginePortDeps = {}): MetricsEnginePort {
  return createUnimplementedPort<MetricsEnginePort>('MetricsEnginePort', 'L3');
}
