import type { LinksTableDto } from '@waggle/contracts/dtos';
import type { TenantTx } from '@waggle/db';
import { loadLinksTable } from '../../app/api/views/_lib/links';
import { loadProgramContext, loadRunStatus, type RunStatus } from '../../app/api/views/_lib/program';
import { ApiError } from '../../lib/errors';

export interface LinkTargets {
  buckets: { id: string; name: string }[];
  destinations: { id: string; name: string; supportsDirect: boolean }[];
  /** Active hosts for short links, the default one first. */
  hosts: { id: string; hostname: string }[];
  tags: { id: string; dimension: 'angle' | 'format'; label: string }[];
}

/** What the form for a new link offers. No API lists destinations or hosts. */
export async function loadLinkTargets(trx: TenantTx, orgId: string, programId: string): Promise<LinkTargets> {
  const buckets = await trx
    .selectFrom('source_bucket').select(['id', 'name'])
    .where('org_id', '=', orgId).where('program_id', '=', programId)
    .orderBy('sort_order').orderBy('key')
    .execute();
  const destinations = await trx
    .selectFrom('destination').select(['id', 'name', 'arrival_url_pattern'])
    .where('org_id', '=', orgId).where('status', '=', 'active')
    .orderBy('name').orderBy('id')
    .execute();
  const { default_host_id: defaultHost } = await trx.selectFrom('organization').select('default_host_id').where('id', '=', orgId).executeTakeFirstOrThrow();
  const hosts = await trx
    .selectFrom('host').select(['id', 'hostname'])
    // Our own and the shared ones, exactly those that the route accepts.
    .where((eb) => eb.or([eb('org_id', '=', orgId), eb('org_id', 'is', null)])).where('status', '=', 'active')
    .orderBy((eb) => eb.case().when('id', '=', defaultHost).then(0).else(1).end()).orderBy('hostname')
    .execute();
  const tags = await trx
    .selectFrom('program_tag').select(['id', 'dimension', 'label'])
    .where('org_id', '=', orgId).where('program_id', '=', programId).where('status', '=', 'active')
    .orderBy('label').orderBy('id')
    .execute();
  return { buckets, hosts, tags, destinations: destinations.map(({ id, name, arrival_url_pattern: pattern }) => ({ id, name, supportsDirect: pattern !== null })) };
}

export async function hasLaborRate(trx: TenantTx, orgId: string, programId: string): Promise<boolean> {
  const program = await trx
    .selectFrom('program').select('default_labor_rate_cents').where('org_id', '=', orgId).where('id', '=', programId).executeTakeFirstOrThrow();
  return program.default_labor_rate_cents !== null;
}

/** An old bookmark may name a goal that is gone. The page then shows the default goal and says so. */
export async function loadTable(
  trx: TenantTx, orgId: string, programId: string, goal: string | undefined,
): Promise<{ table: LinksTableDto; isGoalUnknown: boolean; run: RunStatus | null }> {
  const run = await loadRunStatus(trx, await loadProgramContext(trx, orgId, programId, undefined));
  try {
    return { run, table: await loadLinksTable(trx, orgId, programId, goal), isGoalUnknown: false };
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== 'unknown_goal') throw error;
    return { run, table: await loadLinksTable(trx, orgId, programId, undefined), isGoalUnknown: true };
  }
}
