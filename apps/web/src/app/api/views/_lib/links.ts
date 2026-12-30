import { type LinkInspectorDto, LinkInspectorDtoSchema, type LinksTableDto, LinksTableDtoSchema } from '@waggle/contracts/dtos';
import { ATTRIBUTION_WINDOW_DAYS_DEFAULT } from '@waggle/contracts/constants';
import type { TenantTx } from '@waggle/db';
import { computeCostBreakdown } from '@waggle/metrics';
import { sql } from 'kysely';
import { notFound } from '../../programs/_shared/http';
import { buildFunnel } from './funnel';
import { buildLinkRows, type LinkRowsInput } from './link-rows';
import { costPeriod, loadBuckets, loadClicks, loadCosts, loadCredits, loadPlacementRows, loadProgramContext, type ProgramContext } from './program';

async function loadRowsInput(trx: TenantTx, context: ProgramContext, stageIds: readonly string[]): Promise<LinkRowsInput> {
  return {
    context,
    buckets: await loadBuckets(trx, context),
    placements: await loadPlacementRows(trx, context),
    clicks: await loadClicks(trx, context),
    credits: await loadCredits(trx, context, stageIds),
    costs: await loadCosts(trx, context),
  };
}

export async function loadLinksTable(trx: TenantTx, orgId: string, programId: string, goalKey: string | undefined): Promise<LinksTableDto> {
  const context = await loadProgramContext(trx, orgId, programId, goalKey);
  const stageIds = [context.goal, context.started].flatMap((stage) => (stage ? [stage.id] : []));
  return LinksTableDtoSchema.parse({
    program_id: programId,
    generated_at: new Date().toISOString(),
    timezone: context.program.timezone,
    currency: context.program.currency,
    window_days: context.run?.windowDays ?? ATTRIBUTION_WINDOW_DAYS_DEFAULT,
    goal_stage_key: context.goal?.key ?? null,
    goal_options: context.stages.map((stage) => ({ stage_key: stage.key, label: stage.label })),
    attribution_run_id: context.run?.id ?? null,
    rows: buildLinkRows(await loadRowsInput(trx, context, stageIds)),
  });
}

/** `id` names a placement, or a source bucket, whose address is that of its default link. */
export async function loadLinkInspector(
  trx: TenantTx,
  orgId: string,
  programId: string,
  id: string,
  goalKey: string | undefined,
): Promise<LinkInspectorDto> {
  const context = await loadProgramContext(trx, orgId, programId, goalKey);
  const input = await loadRowsInput(trx, context, context.stages.map((stage) => stage.id));
  const row = buildLinkRows(input).find((candidate) => candidate.id === id);
  if (!row) throw notFound();

  const isBucket = row.row_kind === 'source_bucket';
  const placements = input.placements.filter((placement) => (isBucket ? placement.source_bucket_id === id : placement.id === id));
  const main = isBucket ? placements.find((placement) => placement.is_universal_default && placement.status === 'active') : placements[0];
  const details = main ? await loadDetails(trx, orgId, main.id) : null;
  const versions = main ? await loadVersions(trx, orgId, main.id) : [];

  const credits = input.credits.filter(
    (credit) => credit.view === 'last_touch' && (isBucket ? credit.source_bucket_id === id : credit.placement_ref_id === id),
  );
  const cost = computeCostBreakdown(input.costs, {
    program_id: programId,
    ...costPeriod(input.costs),
    ...(isBucket
      ? { scope_kind: 'source_bucket', source_bucket_id: id, child_placement_ref_ids: placements.map((placement) => placement.id) }
      : { scope_kind: 'placement_ref', placement_ref_id: id }),
  });

  return LinkInspectorDtoSchema.parse({
    row,
    destination_url: versions[0]?.destination_url ?? null,
    short_url: details?.hostname && details.code ? `https://${details.hostname}/${details.code}` : null,
    direct_url: details ? directUrl(details) : null,
    angle_tag: details?.angle_tag ?? null,
    format_tag: details?.format_tag ?? null,
    manual_note: details?.manual_note ?? null,
    last_click_at: await loadLastClick(trx, context, placements.map((placement) => placement.ref_code)),
    last_conversion_sync_at: await loadLastSync(trx, context),
    funnel: buildFunnel(
      context.stages,
      (stage) =>
        context.run && credits.filter((credit) => credit.stage_id === stage.id).reduce((sum, credit) => sum + credit.conversions, 0),
      context.conversionProvenance,
    ),
    cost,
    link_versions: versions,
  });
}

function loadDetails(trx: TenantTx, orgId: string, placementId: string) {
  return trx
    .selectFrom('placement_ref as p')
    .innerJoin('destination as d', (join) => join.onRef('d.org_id', '=', 'p.org_id').onRef('d.id', '=', 'p.destination_id'))
    .leftJoin('short_binding as b', (join) =>
      join.onRef('b.org_id', '=', 'p.org_id').onRef('b.placement_ref_id', '=', 'p.id').on('b.code_kind', '=', 'canonical').on('b.status', '=', 'active'),
    )
    .leftJoin('host as h', 'h.id', 'b.host_id')
    .leftJoin('program_tag as angle', (join) => join.onRef('angle.org_id', '=', 'p.org_id').onRef('angle.id', '=', 'p.angle_tag_id'))
    .leftJoin('program_tag as format', (join) => join.onRef('format.org_id', '=', 'p.org_id').onRef('format.id', '=', 'p.format_tag_id'))
    .select([
      'p.ref_code', 'p.published_form', 'p.manual_note', 'd.arrival_url_pattern', 'b.code', 'h.hostname',
      'angle.label as angle_tag', 'format.label as format_tag',
    ])
    .where('p.org_id', '=', orgId)
    .where('p.id', '=', placementId)
    .orderBy('b.id')
    .limit(1)
    .executeTakeFirstOrThrow(notFound);
}

function directUrl(details: { published_form: string; arrival_url_pattern: string | null; ref_code: string }): string | null {
  if (details.published_form === 'wrapped' || !details.arrival_url_pattern?.includes('{ref}')) return null;
  return details.arrival_url_pattern.replace('{ref}', details.ref_code);
}

async function loadVersions(trx: TenantTx, orgId: string, placementId: string) {
  const rows = await trx
    .selectFrom('link_version')
    .select(['id', 'version', 'destination_url', 'effective_from', 'effective_to'])
    .where('org_id', '=', orgId)
    .where('placement_ref_id', '=', placementId)
    .orderBy('version', 'desc')
    .execute();
  return rows.map((row) => ({
    ...row,
    effective_from: row.effective_from.toISOString(),
    effective_to: row.effective_to?.toISOString() ?? null,
  }));
}

/** Counts what the click columns count: neither carries nor machine traffic. */
async function loadLastClick(trx: TenantTx, { orgId, program }: ProgramContext, refCodes: string[]): Promise<string | null> {
  if (refCodes.length === 0) return null;
  const row = await trx
    .selectFrom('event')
    .select((eb) => eb.fn.max('occurred_at').as('at'))
    .where('org_id', '=', orgId)
    .where('program_id', '=', program.id)
    .where('event_type', '=', 'arrival')
    .where('ref_code', 'in', refCodes)
    .where('carry', '=', false)
    .where('traffic_class', 'in', ['human', 'unknown'])
    .executeTakeFirst();
  return row?.at?.toISOString() ?? null;
}

async function loadLastSync(trx: TenantTx, { orgId, program }: ProgramContext): Promise<string | null> {
  const row = await trx
    .selectFrom('connection')
    .select(sql<Date | null>`max(last_sync_at)`.as('at'))
    .where('org_id', '=', orgId)
    .where((eb) => eb.or([eb('program_id', '=', program.id), eb('program_id', 'is', null)]))
    .where('status', '=', 'active')
    .executeTakeFirst();
  return row?.at?.toISOString() ?? null;
}
