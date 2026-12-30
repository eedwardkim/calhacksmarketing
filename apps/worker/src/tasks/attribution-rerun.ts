import { UuidSchema } from '@waggle/contracts/primitives';
import { lockAttributionProgram, withTenantTx } from '@waggle/db';
import { z } from 'zod';
import { recomputeAttribution } from '../attribution-run';
import type { WorkerTask } from './index';

export const ProgramPayloadSchema = z.object({ org_id: UuidSchema, program_id: UuidSchema });

export const rerunAttribution: WorkerTask = async (deps, payload) => {
  const { org_id: orgId, program_id: programId } = ProgramPayloadSchema.parse(payload);
  await withTenantTx(deps.db, orgId, async (trx) => {
    // Before any read: see lockAttributionProgram for what goes wrong the other way round.
    await lockAttributionProgram(trx, orgId, programId);
    const program = await trx.selectFrom('program').select('sealed_at').where('org_id', '=', orgId).where('id', '=', programId).executeTakeFirst();
    // Its numbers are final, or there is nothing left to compute.
    if (!program || program.sealed_at) return;
    await recomputeAttribution(trx, deps, orgId, programId);
  });
};
