import { BANNED_SOURCE_BUCKET_KEYS } from '@waggle/contracts/constants';
import { withTenantTx } from '@waggle/db';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { authenticate, authorizeProgram, authorizeRow, parseId, READ_ROLES, WRITE_ROLES } from '../programs/_shared/access';
import { rejectIfInUse } from '../programs/_shared/db-errors';
import { IdSchema, KeySchema, LabelSchema, PositionSchema, ProgramQuerySchema } from '../programs/_shared/fields';
import { assertNotEmpty, json, noContent, notFound, readBody, readQuery, route, type RouteDeps, unprocessable } from '../programs/_shared/http';

const optionalShape = {
  default_campaign_id: IdSchema.nullable(),
  sort_order: PositionSchema,
  is_nurture_default: z.boolean(),
};
const CreateBucketSchema = z.strictObject({
  program_id: IdSchema,
  key: z.string(),
  name: LabelSchema,
  channel_group: LabelSchema,
  ...z.object(optionalShape).partial().shape,
});
/** `key` identifies the bucket in exports and across cycles, so it does not change. */
const PatchBucketSchema = z.strictObject({ name: LabelSchema, channel_group: LabelSchema, ...optionalShape }).partial();

const COLUMNS = [
  'id', 'program_id', 'default_campaign_id', 'key', 'name', 'channel_group', 'sort_order', 'is_nurture_default',
] as const;

/** Computed rows such as Unattributed never exist as a bucket (V3 §2.2), in any spelling. */
function assertBucketKey(key: string): void {
  const folded = key.trim().toLowerCase().replaceAll('-', '_');
  if (BANNED_SOURCE_BUCKET_KEYS.some((banned) => banned === folded)) {
    throw unprocessable('computed_row_key', 'This key is reserved for a computed row.');
  }
  if (!KeySchema.safeParse(key).success) {
    throw unprocessable('invalid_key', 'Use lowercase letters, digits, dashes and underscores for the key.');
  }
}

export function createSourceBucketHandlers(injected?: RouteDeps) {
  return {
    collection: {
      GET: route<RouteDeps, unknown>(injected, async (request, deps) => {
        const actor = await authenticate(request, deps);
        const query = readQuery(request, ProgramQuerySchema);
        const programId = await authorizeProgram(deps, actor, READ_ROLES, query.program_id);
        const items = await withTenantTx(deps.db, actor.orgId, (trx) =>
          trx
            .selectFrom('source_bucket')
            .select(COLUMNS)
            .where('org_id', '=', actor.orgId)
            .where('program_id', '=', programId)
            .orderBy('sort_order')
            .orderBy('key')
            .execute(),
        );
        return json({ items });
      }),

      POST: route<RouteDeps, unknown>(injected, async (request, deps) => {
        const actor = await authenticate(request, deps);
        const input = await readBody(request, CreateBucketSchema);
        await authorizeProgram(deps, actor, WRITE_ROLES, input.program_id);
        assertBucketKey(input.key);
        const row = await withTenantTx(deps.db, actor.orgId, (trx) =>
          trx.insertInto('source_bucket').values({ org_id: actor.orgId, id: uuidv7(), ...input }).returning(COLUMNS).executeTakeFirstOrThrow(),
        );
        return json(row, 201);
      }),
    },

    item: {
      GET: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        await authorizeRow(deps, actor, READ_ROLES, 'source_bucket', params.id);
        const row = await withTenantTx(deps.db, actor.orgId, (trx) =>
          trx.selectFrom('source_bucket').select(COLUMNS).where('org_id', '=', actor.orgId).where('id', '=', parseId(params.id)).executeTakeFirstOrThrow(notFound),
        );
        return json(row);
      }),

      PATCH: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        await authorizeRow(deps, actor, WRITE_ROLES, 'source_bucket', params.id);
        const patch = await readBody(request, PatchBucketSchema);
        assertNotEmpty(patch);
        const row = await withTenantTx(deps.db, actor.orgId, (trx) =>
          trx
            .updateTable('source_bucket')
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
        await authorizeRow(deps, actor, WRITE_ROLES, 'source_bucket', params.id);
        await rejectIfInUse(
          withTenantTx(deps.db, actor.orgId, (trx) =>
            trx.deleteFrom('source_bucket').where('org_id', '=', actor.orgId).where('id', '=', parseId(params.id)).execute(),
          ),
        );
        return noContent();
      }),
    },
  };
}
