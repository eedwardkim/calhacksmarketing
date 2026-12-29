import { RECON_HIDE_PCT, RECON_WARN_PCT, type ReconciliationResult } from '@waggle/contracts';

export interface StageReconciliation {
  stage_key: string;
  result: ReconciliationResult;
}

/** V3 §6. Both thresholds are exclusive. */
export function computeReconciliation(originActive: number, coreActive: number): ReconciliationResult {
  const delta_pct = (Math.abs(originActive - coreActive) / Math.max(originActive, coreActive, 1)) * 100;
  const status = delta_pct > RECON_HIDE_PCT ? 'hide' : delta_pct > RECON_WARN_PCT ? 'warn' : 'ok';
  return { status, origin_active: originActive, core_active: coreActive, delta_pct };
}

/** The program badge shows the worst stage. A stage without an origin baseline has no gap to compare. */
export function reconcileStages(
  stages: readonly { stage_key: string; origin_active: number | null; core_active: number }[],
): { stages: StageReconciliation[]; worst: StageReconciliation | null } {
  const reconciled = stages.map(({ stage_key, origin_active, core_active }): StageReconciliation => ({
    stage_key,
    result:
      origin_active === null
        ? { status: 'unavailable', origin_active, core_active, delta_pct: null }
        : computeReconciliation(origin_active, core_active),
  }));

  let worst = reconciled[0] ?? null;
  for (const stage of reconciled) {
    if (worst && (stage.result.delta_pct ?? -1) > (worst.result.delta_pct ?? -1)) worst = stage;
  }
  return { stages: reconciled, worst };
}
