import { CLOCK_SKEW_MAX_S } from '@waggle/contracts/constants';
import { UtmSchema } from '@waggle/contracts/ingest';
import type { EdgePublisherPort } from '@waggle/contracts/ports';
import { hasControlChar, Iso8601Schema } from '@waggle/contracts/primitives';
import { type TenantTx, withTenantTx } from '@waggle/db';
import { sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { type Actor, authenticate, authorizeProgram, authorizeRow, parseId, READ_ROLES, WRITE_ROLES } from '../programs/_shared/access';
import { ProgramQuerySchema } from '../programs/_shared/fields';
import {
  assertNotEmpty, conflict, json, noContent, notFound, readBody, readQuery, route, type RouteDeps, unprocessable,
} from '../programs/_shared/http';
import { publish } from './[id]/publish/handlers';
import { createPlacement, loadPlacements, newPlacementShape, PatchPlacementSchema, retirePlacement, updatePlacement } from './placements';

export interface LinkDeps extends RouteDeps {
  /** Without one, a retired link stays pending until somebody publishes it. */
  edgePublisher?: EdgePublisherPort;
}

const CreateLinkSchema = z.strictObject({ ...newPlacementShape, is_universal_default: z.boolean().default(false) });

/** Folded and checked exactly like ingest does with a touch, otherwise the rule would never match one. */
const UtmValueSchema = z
  .string()
  .max(512)
  .refine((value) => !hasControlChar(value))
  .transform((value) => value.trim().toLowerCase())
  // UtmSchema drops an empty value instead of refusing it.
  .refine((value) => value.length >= 1 && value.length <= 128 && UtmSchema.safeParse({ source: value }).success);

const PromoteUtmSchema = z.strictObject({
  ...newPlacementShape,
  utm_source: UtmValueSchema,
  utm_medium: UtmValueSchema,
  effective_from: Iso8601Schema.optional(),
});

/**
 * Creating or changing a link writes to the database only, and `POST /api/links/[id]/publish` sends it to the
 * edge. Retiring does both, because a retired link has to stop within KILL_SWITCH_SLA_S (V3 §10).
 */
export function createLinkHandlers(injected?: LinkDeps) {
  return {
    collection: {
      GET: route<LinkDeps, unknown>(injected, async (request, deps) => {
        const actor = await authenticate(request, deps);
        const query = readQuery(request, ProgramQuerySchema);
        const programId = await authorizeProgram(deps, actor, READ_ROLES, query.program_id);
        return json({ items: await withTenantTx(deps.db, actor.orgId, (trx) => loadPlacements(trx, actor.orgId, { programId })) });
      }),

      POST: route<LinkDeps, unknown>(injected, async (request, deps) => {
        const actor = await authenticate(request, deps);
        const input = await readBody(request, CreateLinkSchema);
        await authorizeProgram(deps, actor, WRITE_ROLES, input.program_id);
        const link = await withTenantTx(deps.db, actor.orgId, async (trx) => loadOne(trx, actor, await createPlacement(trx, actor, input)));
        return json(link, 201);
      }),
    },

    item: {
      GET: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        await authorizeRow(deps, actor, READ_ROLES, 'placement_ref', params.id);
        return json(await withTenantTx(deps.db, actor.orgId, (trx) => loadOne(trx, actor, parseId(params.id))));
      }),

      PATCH: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        await authorizeRow(deps, actor, WRITE_ROLES, 'placement_ref', params.id);
        const id = parseId(params.id);
        const patch = await readBody(request, PatchPlacementSchema);
        assertNotEmpty(patch);
        const link = await withTenantTx(deps.db, actor.orgId, async (trx) => {
          await updatePlacement(trx, actor, id, patch);
          return loadOne(trx, actor, id);
        });
        return json(link);
      }),

      /** Retires the link. Rows are kept, because touches, credits and printed codes refer to them. */
      DELETE: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        await authorizeRow(deps, actor, WRITE_ROLES, 'placement_ref', params.id);
        const id = parseId(params.id);
        const { hadActiveBindings } = await withTenantTx(deps.db, actor.orgId, (trx) => retirePlacement(trx, actor, id));
        return noContent({ 'X-Edge-Sync-Status': hadActiveBindings ? await syncRetired(deps, actor.orgId, id) : 'not_applicable' });
      }),
    },

    promoteUtm: {
      /**
       * Gives a hand-built UTM link a placement from now on (V3 §2.2). Ingest applies the rule to touches
       * that arrive later. Earlier touches stay under Unregistered link, and nothing here rewrites them.
       */
      POST: route<LinkDeps, unknown>(injected, async (request, deps) => {
        const actor = await authenticate(request, deps);
        const { utm_source, utm_medium, effective_from, ...input } = await readBody(request, PromoteUtmSchema);
        await authorizeProgram(deps, actor, WRITE_ROLES, input.program_id);
        if (effective_from !== undefined && Date.parse(effective_from) < Date.now() - CLOCK_SKEW_MAX_S * 1000) {
          throw unprocessable('effective_from_in_past', 'A promotion only applies to future visits.');
        }
        const result = await withTenantTx(deps.db, actor.orgId, async (trx) => {
          await assertNotPromoted(trx, actor, input.program_id, utm_source, utm_medium);
          const placementId = await createPlacement(trx, actor, { ...input, is_universal_default: false });
          const rule = await trx
            .insertInto('utm_match_rule')
            .values({
              org_id: actor.orgId,
              id: uuidv7(),
              program_id: input.program_id,
              utm_source,
              utm_medium,
              placement_ref_id: placementId,
              // Never earlier than link version 1, whatever the client's clock says.
              effective_from: sql<Date>`greatest(now(), ${effective_from ?? null}::timestamptz)`,
              created_by: actor.userId,
            })
            .returning(['id', 'utm_source', 'utm_medium', 'effective_from'])
            .executeTakeFirstOrThrow();
          return {
            link: await loadOne(trx, actor, placementId),
            utm_match_rule: { ...rule, effective_from: rule.effective_from.toISOString() },
          };
        });
        return json(result, 201);
      }),
    },
  };
}

/** After the commit, so no connection is held meanwhile. The link is retired either way; a new publish makes up for a failure. */
async function syncRetired({ edgePublisher, ...deps }: LinkDeps, orgId: string, id: string): Promise<'synced' | 'pending'> {
  try {
    if (!edgePublisher) throw new TypeError('no edge publisher');
    await publish({ ...deps, edgePublisher }, orgId, id, null);
    return 'synced';
  } catch (error) {
    // The class only: a message can name the URL.
    console.error('[links] retire_edge_publish_failed', { errorClass: error instanceof Error ? error.name : typeof error });
    return 'pending';
  }
}

async function loadOne(trx: TenantTx, actor: Actor, id: string) {
  const [link] = await loadPlacements(trx, actor.orgId, { id });
  if (!link) throw notFound();
  return link;
}

/** The lock makes a double click wait for the first request instead of creating a second placement. */
async function assertNotPromoted(trx: TenantTx, actor: Actor, programId: string, source: string, medium: string): Promise<void> {
  const key = JSON.stringify(['promote-utm', actor.orgId, programId, source, medium]);
  await sql`select pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`.execute(trx);
  const existing = await trx
    .selectFrom('utm_match_rule as r')
    .innerJoin('placement_ref as p', (join) => join.onRef('p.org_id', '=', 'r.org_id').onRef('p.id', '=', 'r.placement_ref_id'))
    .select('r.id')
    .where('r.org_id', '=', actor.orgId)
    .where('r.program_id', '=', programId)
    .where('r.utm_source', '=', source)
    .where('r.utm_medium', '=', medium)
    .where('p.status', '=', 'active')
    .limit(1)
    .executeTakeFirst();
  if (existing) throw conflict('utm_already_promoted', 'These UTM values already belong to an active link.');
}
