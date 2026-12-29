import type { AttributionEnginePort } from '@waggle/contracts/ports';
import { computeRunCredits } from './credits';

export { ATTRIBUTION_MODEL_VERSION, computeRunCredits } from './credits';
export { evaluateModelSensitivity } from './model-sensitivity';
export { toAttributionTouch, type AttributionPlacementSnapshot, type AttributionTouchRow } from './touch-row';

/** The engine is pure and performs no I/O (V3 §9.3), so there is nothing to inject. */
export type AttributionEnginePortDeps = Readonly<Record<string, never>>;

export function createAttributionEnginePort(_deps: AttributionEnginePortDeps = {}): AttributionEnginePort {
  return { computeRunCredits };
}
