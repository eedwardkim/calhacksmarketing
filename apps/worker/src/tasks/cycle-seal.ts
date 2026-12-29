import { lockAttributionProgram, withTenantTx } from '@waggle/db';
import { sealCycle } from '@waggle/governance';
import { recordSystemAudit } from '../audit';
import { recomputeAttribution } from '../attribution-run';
import { JobError } from '../report';
import { ProgramPayloadSchema } from './attribution-rerun';
import type { WorkerTask } from './index';

/**
 * Turns a finished cycle into its permanent record (V3 §5.3 rollup_sealed). The attribution is computed
 * once more in the same transaction: nothing can change between the last run and the seal, and every later
 * rerun finds the program sealed.
 */
export const sealProgramCycle: WorkerTask = async (deps, payload) => {
  const { org_id: orgId, program_id: programId } = ProgramPayloadSchema.parse(payload);
  await withTenantTx(deps.db, orgId, async (trx) => {
    await lockAttributionProgram(trx, orgId, programId);
    const program = await trx.selectFrom('program').select('sealed_at').where('org_id', '=', orgId).where('id', '=', programId).executeTakeFirst();
    if (!program) throw new JobError('unknown_program');
    if (program.sealed_at) return; // the job was repeated after it had already committed

    const runId = await recomputeAttribution(trx, deps, orgId, programId);
    const sealed = await sealCycle(trx, deps.firewall, { orgId, programId });
    await recordSystemAudit(trx, {
      orgId, action: 'cycle.sealed', targetType: 'program', targetId: programId, rowCount: sealed.payload.rows.length,
      metadata: {
        rollup_sealed_id: sealed.id, attribution_run_id: runId, checksum_sha256: sealed.payload.checksum_sha256,
        provenance: sealed.payload.provenance, omitted_cost_figures: sealed.omittedCosts,
      },
    });
  });
};
