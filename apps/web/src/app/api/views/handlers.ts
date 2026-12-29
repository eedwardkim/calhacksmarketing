import { withTenantTx } from '@waggle/db';
import { z } from 'zod';
import { authenticate, authorize, authorizeProgram, parseId, READ_ROLES } from '../programs/_shared/access';
import { ProgramQuerySchema } from '../programs/_shared/fields';
import { json, readQuery, route, type RouteDeps } from '../programs/_shared/http';
import { loadLinkInspector, loadLinksTable } from './_lib/links';
import { loadOverview } from './_lib/overview';

/** Without `goal` the views use the program's primary goal. */
const GoalQuerySchema = z.object({ goal: z.string().min(1).optional() });
const ViewQuerySchema = ProgramQuerySchema.extend(GoalQuerySchema.shape);

export function createViewHandlers(injected?: RouteDeps) {
  return {
    links: {
      GET: route<RouteDeps, unknown>(injected, async (request, deps) => {
        const actor = await authenticate(request, deps);
        const query = readQuery(request, ViewQuerySchema);
        const programId = await authorizeProgram(deps, actor, READ_ROLES, query.program_id);
        return json(await withTenantTx(deps.db, actor.orgId, (trx) => loadLinksTable(trx, actor.orgId, programId, query.goal)));
      }),
    },

    link: {
      GET: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        const id = parseId(params.id);
        const programId = await authorize(deps, actor, READ_ROLES, async (trx) => {
          const placement = await trx.selectFrom('placement_ref').select('program_id').where('org_id', '=', actor.orgId).where('id', '=', id).executeTakeFirst();
          if (placement) return placement.program_id;
          const bucket = await trx.selectFrom('source_bucket').select('program_id').where('org_id', '=', actor.orgId).where('id', '=', id).executeTakeFirst();
          return bucket?.program_id;
        });
        const { goal } = readQuery(request, GoalQuerySchema);
        return json(await withTenantTx(deps.db, actor.orgId, (trx) => loadLinkInspector(trx, actor.orgId, programId, id, goal)));
      }),
    },

    overview: {
      GET: route<RouteDeps, unknown>(injected, async (request, deps) => {
        const actor = await authenticate(request, deps);
        const query = readQuery(request, ViewQuerySchema);
        const programId = await authorizeProgram(deps, actor, READ_ROLES, query.program_id);
        return json(await withTenantTx(deps.db, actor.orgId, (trx) => loadOverview(trx, actor.orgId, programId, query.goal)));
      }),
    },
  };
}
