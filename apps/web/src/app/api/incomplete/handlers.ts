import { recordAudit } from '@waggle/auth';
import {
  EXPORT_STEP_UP_MAX_AGE_S, INCOMPLETE_EXPORT_MAX_ROWS, INCOMPLETE_EXPORT_ORG_DAILY_MAX, INCOMPLETE_EXPORT_USER_DAILY_MAX,
  INCOMPLETE_PAGE_MAX, STEP_UP_MUTATION_MAX_AGE_S,
} from '@waggle/contracts/constants';
import { type IncompleteBrowserItem, IncompleteBrowserPageDtoSchema, type ReminderResponseDto } from '@waggle/contracts/dtos';
import { withTenantTx } from '@waggle/db';
import { getContainer } from '../../../lib/container';
import { getWebEnv } from '../../../lib/env';
import { ApiError, toErrorResponse } from '../../../lib/errors';
import type { Actor } from '../programs/_shared/access';
import { authorizeIncomplete, type IncompleteDeps, type ProgramScope } from './access';
import { CSV_CONTENT_TYPE, csvFilename, toCsv, watermarkValue } from './csv';
import { sendReminders } from './origin-client';
import {
  assertSameOrigin, IncompleteExportSchema, type IncompleteQuery, IncompleteQuerySchema, IncompleteReminderSchema, readWrapper,
} from './request';
import { scanIncomplete } from './scan';

const DAY_S = 86_400;

/** Contact data: no cache keeps it, and nothing about the request reaches another site. Errors carry these too. */
export const PRIVATE_HEADERS = {
  'Cache-Control': 'no-store',
  Pragma: 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
} as const;

export function createIncompleteHandlers(injected?: IncompleteDeps) {
  /** Tests inject their dependencies. Production resolves them per request, so a build needs no env. */
  const route = (run: (request: Request, deps: IncompleteDeps) => Promise<Response>) => async (request: Request): Promise<Response> => {
    try {
      return await run(request, injected ?? resolveDeps());
    } catch (error) {
      const response = toErrorResponse(error);
      Object.entries(PRIVATE_HEADERS).forEach(([name, value]) => response.headers.set(name, value));
      return response;
    }
  };

  return {
    list: route(async (request, deps) => {
      assertSameOrigin(request, deps.env.BETTER_AUTH_URL);
      const query = await readWrapper(request, IncompleteQuerySchema);
      const scope = await authorizeIncomplete(request, deps, query.program_id);
      await assertKnownFilters(deps, scope, query);
      const page = await scanIncomplete(deps, scope, query, Math.min(query.limit, INCOMPLETE_PAGE_MAX));
      // Strict: a page that still carried the pseudonymous key would fail here instead of leaking it.
      return Response.json(IncompleteBrowserPageDtoSchema.parse(page), { headers: PRIVATE_HEADERS });
    }),

    export: route(async (request, deps) => {
      assertSameOrigin(request, deps.env.BETTER_AUTH_URL);
      const body = await readWrapper(request, IncompleteExportSchema);
      const scope = await authorizeIncomplete(request, deps, body.program_id, { requireExport: true });
      assertStepUp(deps, scope.actor, EXPORT_STEP_UP_MAX_AGE_S);
      await assertKnownFilters(deps, scope, body);
      await consumeExportQuota(deps, scope.actor);

      const { items, is_partial_scan: isPartial } = await scanIncomplete(deps, scope, body, INCOMPLETE_EXPORT_MAX_ROWS);
      const exportedAt = deps.now();
      const csv = toCsv(
        {
          exportedBy: scope.actor.userId, exportedAt, programSlug: scope.programKey, filter: filterText(body), rowCount: items.length,
          reason: body.reason,
        },
        CSV_COLUMNS.map(([name]) => name),
        items.map((item) => CSV_COLUMNS.map(([, read]) => read(item))),
      );
      // Committed before the first byte leaves: an export that cannot be recorded does not happen.
      await audit(deps, scope, 'incomplete.export', items.length, watermarkValue(body.reason, 160), {
        stage_key: body.stage_key ?? null,
        min_idle_hours: body.min_idle_hours ?? null,
        source: sourceText(body),
        partial: isPartial,
      });
      const filename = csvFilename(`incomplete-${scope.programKey}-${exportedAt.toISOString().slice(0, 10)}`);
      return new Response(csv, {
        headers: {
          ...PRIVATE_HEADERS,
          'Content-Type': CSV_CONTENT_TYPE,
          'Content-Disposition': `attachment; filename="${filename}"`,
          // The file itself has a fixed format, so the page has to be told that rows are missing.
          'X-Waggle-Partial': String(isPartial),
        },
      });
    }),

    reminders: route(async (request, deps) => {
      assertSameOrigin(request, deps.env.BETTER_AUTH_URL);
      const { program_id: programId, ...reminder } = await readWrapper(request, IncompleteReminderSchema);
      const scope = await authorizeIncomplete(request, deps, programId, { reminders: true });
      assertStepUp(deps, scope.actor, STEP_UP_MUTATION_MAX_AGE_S);
      await assertKnownFilters(deps, scope, reminder);

      const record = (status: ReminderResponseDto['status'] | 'requested' | 'unconfirmed', run?: ReminderResponseDto) =>
        audit(deps, scope, 'incomplete.reminder', run?.counts.queued_for_send, undefined, {
          idempotency_key: reminder.idempotency_key,
          run_id: run?.run_id ?? null,
          status,
          dry_run: reminder.dry_run,
          stage_key: reminder.stage_key ?? null,
          min_idle_hours: reminder.min_idle_hours ?? null,
          template_key: reminder.template_key,
          campaign_key: reminder.campaign_key,
          holdout_percent: reminder.holdout_percent,
          max_recipients: reminder.max_recipients,
          is_final_deadline: reminder.is_final_deadline,
        });
      // Committed before the first message leaves: reminders that cannot be recorded are not sent.
      if (!reminder.dry_run) await record('requested');
      let run: ReminderResponseDto;
      try {
        run = await sendReminders(deps, scope, reminder);
      } catch (error) {
        await record('unconfirmed'); // the origin may still have sent something
        throw error;
      }
      await record(run.status, run);
      return Response.json(run, { headers: PRIVATE_HEADERS });
    }),
  };
}

function resolveDeps(): IncompleteDeps {
  const { db, authGuard, rateLimit } = getContainer();
  return { db, authGuard, rateLimit, env: getWebEnv(), fetch: globalThis.fetch, now: () => new Date() };
}

function assertStepUp({ authGuard, now }: IncompleteDeps, { authTimeUnix }: Actor, maxAgeSec: number): void {
  authGuard.assertStepUp(authTimeUnix, maxAgeSec, Math.floor(now().getTime() / 1000));
}

/**
 * An unknown source would scan up to a thousand people only to match none of them. A stage that is hidden
 * from marketing gets the answer of an unknown one, so that nobody can ask who was let in.
 */
async function assertKnownFilters(
  { db }: IncompleteDeps, { actor, programId }: ProgramScope, { stage_key: stageKey, source_bucket_key: sourceKey }: Pick<IncompleteQuery, 'stage_key' | 'source_bucket_key'>,
): Promise<void> {
  if (stageKey === undefined && !sourceKey) return;
  await withTenantTx(db, actor.orgId, async (trx) => {
    if (stageKey !== undefined) {
      const stage = await trx
        .selectFrom('program_stage').select('id')
        .where('org_id', '=', actor.orgId).where('program_id', '=', programId).where('key', '=', stageKey).where('is_decision_blind', '=', false)
        .executeTakeFirst();
      if (!stage) throw new ApiError(400, 'unknown_stage', 'This program has no such stage.');
    }
    if (sourceKey) {
      const bucket = await trx
        .selectFrom('source_bucket').select('id')
        .where('org_id', '=', actor.orgId).where('program_id', '=', programId).where('key', '=', sourceKey)
        .executeTakeFirst();
      if (!bucket) throw new ApiError(400, 'unknown_source_bucket', 'This program has no such source bucket.');
    }
  });
}

/** The person first: their own refused attempts must not use up the quota of the organization. */
async function consumeExportQuota({ rateLimit }: IncompleteDeps, { orgId, userId }: Actor): Promise<void> {
  const limits = [
    [`incomplete.export:user:${userId}`, INCOMPLETE_EXPORT_USER_DAILY_MAX],
    ['incomplete.export:org', INCOMPLETE_EXPORT_ORG_DAILY_MAX],
  ] as const;
  for (const [key, limit] of limits) {
    const { allowed, retryAfterSec } = await rateLimit.consume(orgId, key, limit, DAY_S);
    if (!allowed) {
      throw new ApiError(429, 'export_limit_reached', 'The daily number of exports is used up. Try again tomorrow.', {
        'Retry-After': String(retryAfterSec),
      });
    }
  }
}

function audit(
  { db }: IncompleteDeps,
  { actor: { orgId, userId }, programId }: ProgramScope,
  action: 'incomplete.export' | 'incomplete.reminder',
  rowCount: number | undefined,
  reason: string | undefined,
  metadata: Record<string, string | number | boolean | null>,
): Promise<void> {
  return withTenantTx(db, orgId, (trx) =>
    recordAudit(trx, { orgId, actor: { type: 'user', userId }, action, targetType: 'program', targetId: programId, rowCount, reason, metadata }),
  );
}

const sourceText = ({ source_bucket_key: key }: IncompleteQuery): string => (key === undefined ? 'all' : (key ?? 'unattributed'));

/** No comma or semicolon, so the watermark stays a plain comment line unless the reason contains one. */
function filterText(query: IncompleteQuery): string {
  return `stage=${query.stage_key ?? 'all'}|min_idle_hours=${query.min_idle_hours ?? 0}|source=${sourceText(query)}`;
}

const CSV_COLUMNS: readonly (readonly [name: string, read: (item: IncompleteBrowserItem) => string | number | null | undefined])[] = [
  ['email', (item) => item.email],
  ['first_name', (item) => item.first_name],
  ['stage_key', (item) => item.stage_key],
  ['completed_sections', (item) => item.completed_section_keys.length],
  ['total_sections', (item) => item.total_sections],
  ['furthest_section', (item) => item.furthest_section_label],
  ['last_active_at_hour', (item) => item.last_active_at_hour],
  ['idle_hours', (item) => item.idle_hours],
  ['source_bucket', (item) => item.source_bucket_label],
  ['placement_ref', (item) => item.placement_ref_code],
  ['attribution', (item) => item.attribution_label],
  ['warmth_tier', (item) => item.warmth_tier],
];
