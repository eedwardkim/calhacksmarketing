import { SMALL_SAMPLE_SUPPRESS_N } from '@waggle/contracts/constants';
import { type PrivacyMode, TAG_DIMENSIONS, type TagDimension } from '@waggle/contracts/enums';
import type { TenantTx } from '@waggle/db';
import { applySuppression, summarizeClicks } from '@waggle/metrics';
import { sql } from 'kysely';
import { type Cell, cellOf } from '../../../../../components/learnings/cell';
import type { CreativeTagsData, TagResult } from '../../../../../components/learnings/creative-tags';
import { type ClickRow, loadClicks, loadProgramContext, type ProgramContext } from '../../../../api/views/_lib/program';

interface ChildLink {
  id: string;
  angle_tag_id: string | null;
  format_tag_id: string | null;
}

interface TagRow {
  id: string;
  dimension: TagDimension;
  label: string;
  status: 'active' | 'deprecated';
}

interface TagCredit {
  dimension: TagDimension;
  tag_id: string | null;
  conversions: number;
  people: number;
}

export async function loadCreativeTags(trx: TenantTx, orgId: string, programId: string, privacyMode: PrivacyMode): Promise<CreativeTagsData> {
  const context = await loadProgramContext(trx, orgId, programId, undefined);
  const tags = await trx
    .selectFrom('program_tag')
    .select(['id', 'dimension', 'label', 'status'])
    .where('org_id', '=', orgId)
    .where('program_id', '=', programId)
    .orderBy('label')
    .orderBy('id')
    .execute();
  const links = await trx
    .selectFrom('placement_ref')
    .select(['id', 'angle_tag_id', 'format_tag_id'])
    .where('org_id', '=', orgId)
    .where('program_id', '=', programId)
    .where('is_universal_default', '=', false)
    .execute();
  const clicks = await loadClicks(trx, context);
  const missing = privacyMode === 'M0' ? 'locked' : !context.goal ? 'no_goal' : !context.run ? 'no_run' : null;
  const credits = missing === null ? await loadTagCredits(trx, context) : null;

  return {
    goalLabel: context.goal?.label ?? null,
    missing,
    dimensions: TAG_DIMENSIONS.map((dimension) => {
      const own = <T extends { dimension: TagDimension }>(rows: readonly T[]) => rows.filter((row) => row.dimension === dimension);
      return { dimension, tags: buildDimension(dimension, own(tags), links, clicks, credits && own(credits)) };
    }),
  };
}

/** In the order of the tags' names, never by result. Child links without a tag come last, if there are any. */
export function buildDimension(
  dimension: TagDimension, tags: readonly TagRow[], links: readonly ChildLink[], clicks: readonly ClickRow[], credits: readonly TagCredit[] | null,
): TagResult[] {
  const tagOf = (link: ChildLink) => (dimension === 'angle' ? link.angle_tag_id : link.format_tag_id);
  const untagged = { id: null, label: `No ${dimension} tag`, status: 'active' as const };
  const listed = [...tags, ...(links.some((link) => tagOf(link) === null) ? [untagged] : [])];
  const cells = credits && suppressTags(listed.map(({ id }) => credits.find((credit) => credit.tag_id === id)));
  return listed.map(({ id, label, status }, index) => {
    const own = new Set(links.filter((link) => tagOf(link) === id).map((link) => link.id));
    const { edge_clicks, origin_arrivals, click_origin_mode } = summarizeClicks(
      clicks.filter(({ placement_ref_id }) => placement_ref_id !== null && own.has(placement_ref_id)),
    );
    return {
      tagId: id, label, deprecated: status === 'deprecated', links: own.size,
      clicks: { edge_clicks, origin_arrivals, click_origin_mode },
      conversions: cells?.[index] ?? null,
    };
  });
}

/**
 * Every child link has at most one angle and one format, so both tables add up to the same total. That is
 * why the total counts here although no table shows it: the other one could give a single hidden tag away.
 */
function suppressTags(credits: readonly (TagCredit | undefined)[]): Cell[] {
  const row = (row_key: string, conversions: number, sample_n: number) => ({ row_key, label: row_key, sample_n, metrics: { conversions }, provenance: [] });
  const rows = credits.map((credit, index) => row(String(index), credit?.conversions ?? 0, credit?.people ?? 0));
  const total = row('total', rows.reduce((sum, { metrics }) => sum + metrics.conversions, 0), rows.reduce((sum, { sample_n }) => sum + sample_n, 0));
  const table = applySuppression({ dimension: 'tag', metric_keys: ['conversions'], rows, total }, SMALL_SAMPLE_SUPPRESS_N);
  return table.rows.map((suppressed) => cellOf(suppressed, 'conversions'));
}

/** loadCredits counts conversions only, but the small-group rule needs the people behind each tag. */
async function loadTagCredits(trx: TenantTx, { orgId, program, run, goal }: ProgramContext): Promise<TagCredit[]> {
  if (!run || !goal) return [];
  const { rows } = await sql<TagCredit>`
    select t.dimension, t.tag_id, count(*)::int as conversions, count(distinct c.subject_id)::int as people
    from attribution_credit a
    join conversion c on c.org_id = a.org_id and c.id = a.conversion_id
    join placement_ref p on p.org_id = a.org_id and p.id = a.placement_ref_id
    cross join lateral (values ('angle', p.angle_tag_id), ('format', p.format_tag_id)) t(dimension, tag_id)
    where a.org_id = ${orgId} and a.program_id = ${program.id} and a.run_id = ${run.id} and a.view = 'last_touch' and a.credit_kind = 'attributed'
      and c.stage_id = ${goal.id} and not p.is_universal_default
    group by t.dimension, t.tag_id
  `.execute(trx);
  return rows;
}
