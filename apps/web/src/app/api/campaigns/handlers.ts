import { LinkStatusSchema } from '@waggle/contracts/enums';
import { Iso8601Schema } from '@waggle/contracts/primitives';
import { type Database, withTenantTx } from '@waggle/db';
import type { Selectable } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { authenticate, authorizeProgram, authorizeRow, parseId, READ_ROLES, WRITE_ROLES } from '../programs/_shared/access';
import { rejectIfInUse } from '../programs/_shared/db-errors';
import { IdSchema, KeySchema, LabelSchema, ProgramQuerySchema } from '../programs/_shared/fields';
import { assertNotEmpty, json, noContent, notFound, readBody, readQuery, route, type RouteDeps } from '../programs/_shared/http';

const editableShape = { name: LabelSchema, starts_at: Iso8601Schema, ends_at: Iso8601Schema };
const CreateCampaignSchema = z.strictObject({ program_id: IdSchema, key: KeySchema, ...editableShape });
/** `key` names the campaign in exports and reminder runs, so it does not change. */
const PatchCampaignSchema = z.strictObject({ ...editableShape, status: LinkStatusSchema }).partial();

const COLUMNS = ['id', 'program_id', 'key', 'name', 'starts_at', 'ends_at', 'status'] as const;
type CampaignRow = Pick<Selectable<Database['campaign']>, (typeof COLUMNS)[number]>;

const toDto = (row: CampaignRow) => ({ ...row, starts_at: row.starts_at.toISOString(), ends_at: row.ends_at.toISOString() });

export function createCampaignHandlers(injected?: RouteDeps) {
  return {
    collection: {
      GET: route<RouteDeps, unknown>(injected, async (request, deps) => {
        const actor = await authenticate(request, deps);
        const query = readQuery(request, ProgramQuerySchema);
        const programId = await authorizeProgram(deps, actor, READ_ROLES, query.program_id);
        const rows = await withTenantTx(deps.db, actor.orgId, (trx) =>
          trx
            .selectFrom('campaign')
            .select(COLUMNS)
            .where('org_id', '=', actor.orgId)
            .where('program_id', '=', programId)
            .orderBy('starts_at')
            .orderBy('key')
            .execute(),
        );
        return json({ items: rows.map(toDto) });
      }),

      POST: route<RouteDeps, unknown>(injected, async (request, deps) => {
        const actor = await authenticate(request, deps);
        const input = await readBody(request, CreateCampaignSchema);
        await authorizeProgram(deps, actor, WRITE_ROLES, input.program_id);
        const row = await withTenantTx(deps.db, actor.orgId, (trx) =>
          trx.insertInto('campaign').values({ org_id: actor.orgId, id: uuidv7(), ...input }).returning(COLUMNS).executeTakeFirstOrThrow(),
        );
        return json(toDto(row), 201);
      }),
    },

    item: {
      GET: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        await authorizeRow(deps, actor, READ_ROLES, 'campaign', params.id);
        const row = await withTenantTx(deps.db, actor.orgId, (trx) =>
          trx.selectFrom('campaign').select(COLUMNS).where('org_id', '=', actor.orgId).where('id', '=', parseId(params.id)).executeTakeFirstOrThrow(notFound),
        );
        return json(toDto(row));
      }),

      PATCH: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        await authorizeRow(deps, actor, WRITE_ROLES, 'campaign', params.id);
        const patch = await readBody(request, PatchCampaignSchema);
        assertNotEmpty(patch);
        const row = await withTenantTx(deps.db, actor.orgId, (trx) =>
          trx
            .updateTable('campaign')
            .set(patch)
            .where('org_id', '=', actor.orgId)
            .where('id', '=', parseId(params.id))
            .returning(COLUMNS)
            .executeTakeFirstOrThrow(notFound),
        );
        return json(toDto(row));
      }),

      DELETE: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        await authorizeRow(deps, actor, WRITE_ROLES, 'campaign', params.id);
        await rejectIfInUse(
          withTenantTx(deps.db, actor.orgId, (trx) =>
            trx.deleteFrom('campaign').where('org_id', '=', actor.orgId).where('id', '=', parseId(params.id)).execute(),
          ),
        );
        return noContent();
      }),
    },
  };
}
