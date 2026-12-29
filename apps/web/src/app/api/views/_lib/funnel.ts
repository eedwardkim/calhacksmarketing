import type { FunnelStep } from '@waggle/contracts/dtos';
import type { Provenance } from '@waggle/contracts/enums';
import type { StageRow } from './program';

/** A step without a count, or after a step without one, has no rate: null means unavailable, never zero. */
export function buildFunnel(stages: readonly StageRow[], countOf: (stage: StageRow) => number | null, provenance: Provenance[]): FunnelStep[] {
  let previous: number | null = null;
  return stages.map((stage) => {
    const count = countOf(stage);
    const rate = count === null || !previous ? null : count / previous;
    previous = count;
    return { stage_key: stage.key, label: stage.label, position: stage.position, count, rate_from_previous: rate, provenance };
  });
}
