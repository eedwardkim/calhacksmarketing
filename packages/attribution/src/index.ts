import { createUnimplementedPort, type AttributionEnginePort } from '@waggle/contracts';

/** The engine is pure and performs no I/O (V3 §9.3), so there is nothing to inject. */
export type AttributionEnginePortDeps = Readonly<Record<string, never>>;

export function createAttributionEnginePort(_deps: AttributionEnginePortDeps = {}): AttributionEnginePort {
  return createUnimplementedPort<AttributionEnginePort>('AttributionEnginePort', 'L3');
}
