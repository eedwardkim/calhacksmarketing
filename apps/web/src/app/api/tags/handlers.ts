import { TagDimensionSchema, TagStatusSchema } from '@waggle/contracts/enums';
import { withTenantTx } from '@waggle/db';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { authenticate, authorizeProgram, authorizeRow, parseId, READ_ROLES, WRITE_ROLES } from '../programs/_shared/access';
import { rejectIfInUse } from '../programs/_shared/db-errors';
import { IdSchema, LabelSchema, ProgramQuerySchema } from '../programs/_shared/fields';
import { assertNotEmpty, json, noContent, notFound, readBody, readQuery, route, type RouteDeps } from '../programs/_shared/http';

/** A controlled vocabulary: links pick one of these tags and never carry free text (V3 §2.1). */
const TagSlugSchema = z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

const CreateTagSchema = z.strictObject({ program_id: IdSchema, dimension: TagDimensionSchema, slug: TagSlugSchema, label: LabelSchema });
/** dimension and slug are recorded in link_version history, so they stay as they are. */
const PatchTagSchema = z.strictObject({ label: LabelSchema, status: TagStatusSchema }).partial();

const COLUMNS = ['id', 'program_id', 'dimension', 'slug', 'label', 'status'] as const;

export function createTagHandlers(injected?: RouteDeps) {
  return {
    collection: {
      GET: route<RouteDeps, unknown>(injected, async (request, deps) => {
        const actor = await authenticate(request, deps);
        const query = readQuery(request, ProgramQuerySchema);
        const programId = await authorizeProgram(deps, actor, READ_ROLES, query.program_id);
        const items = await withTenantTx(deps.db, actor.orgId, (trx) =>
          trx
            .selectFrom('program_tag')
            .select(COLUMNS)
            .where('org_id', '=', actor.orgId)
            .where('program_id', '=', programId)
            .orderBy('dimension')
            .orderBy('slug')
            .execute(),
        );
        return json({ items });
      }),

      POST: route<RouteDeps, unknown>(injected, async (request, deps) => {
        const actor = await authenticate(request, deps);
        const input = await readBody(request, CreateTagSchema);
        await authorizeProgram(deps, actor, WRITE_ROLES, input.program_id);
        const row = await withTenantTx(deps.db, actor.orgId, (trx) =>
          trx.insertInto('program_tag').values({ org_id: actor.orgId, id: uuidv7(), ...input }).returning(COLUMNS).executeTakeFirstOrThrow(),
        );
        return json(row, 201);
      }),
    },

    item: {
      GET: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        await authorizeRow(deps, actor, READ_ROLES, 'program_tag', params.id);
        const row = await withTenantTx(deps.db, actor.orgId, (trx) =>
          trx.selectFrom('program_tag').select(COLUMNS).where('org_id', '=', actor.orgId).where('id', '=', parseId(params.id)).executeTakeFirstOrThrow(notFound),
        );
        return json(row);
      }),

      PATCH: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        await authorizeRow(deps, actor, WRITE_ROLES, 'program_tag', params.id);
        const patch = await readBody(request, PatchTagSchema);
        assertNotEmpty(patch);
        const row = await withTenantTx(deps.db, actor.orgId, (trx) =>
          trx
            .updateTable('program_tag')
            .set(patch)
            .where('org_id', '=', actor.orgId)
            .where('id', '=', parseId(params.id))
            .returning(COLUMNS)
            .executeTakeFirstOrThrow(notFound),
        );
        return json(row);
      }),

      DELETE: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        await authorizeRow(deps, actor, WRITE_ROLES, 'program_tag', params.id);
        await rejectIfInUse(
          withTenantTx(deps.db, actor.orgId, (trx) =>
            trx.deleteFrom('program_tag').where('org_id', '=', actor.orgId).where('id', '=', parseId(params.id)).execute(),
          ),
        );
        return noContent();
      }),
    },
  };
}
