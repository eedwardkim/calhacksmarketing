import type { IncompleteBrowserItem, IncompleteOriginItem } from '@waggle/contracts/dtos';
import type { TenantTx } from '@waggle/db';
import { computeWarmth } from '@waggle/metrics';
import { sql } from 'kysely';

// The transient join of V3 §4.3. It lives in the memory of one request: contact data never enters a query,
// and the pseudonymous key never leaves this module.

export interface JoinScope {
  orgId: string;
  programId: string;
  now: Date;
}

interface Source {
  bucket: { key: string; label: string } | null;
  refCode: string | null;
  label: string;
}

const UNATTRIBUTED: Source = { bucket: null, refCode: null, label: 'Unattributed' };
const RESIDUAL_LABELS = { unattributed: 'Unattributed', unregistered_utm: 'Unregistered link', relay_origin_unknown: 'Site origin unknown' } as const;

interface JoinedItem {
  item: IncompleteBrowserItem;
  isUnattributed: boolean;
  /** At a stage that is hidden from marketing. Whoever is there must not be shown at all. */
  isDecisionBlind: boolean;
}

/** In the order of `items`. */
export async function joinAttribution(trx: TenantTx, scope: JoinScope, items: readonly IncompleteOriginItem[]): Promise<JoinedItem[]> {
  const subjects = await loadSubjects(trx, scope, items);
  // After an opt-out, the credits of the last run stay until the next one. Nobody may see them in between.
  const ids = [...subjects.values()].filter(({ is_opted_out }) => !is_opted_out).map(({ id }) => id);
  const credits = await loadCredits(trx, scope, ids);
  const touches = await loadLatestTouches(trx, scope, ids);
  const blindStages = await loadBlindStages(trx, scope);

  return items.map((origin) => {
    const subject = subjects.get(keyOf(origin));
    const source = (subject && (credits.get(`${subject.id} ${origin.stage_key}`) ?? touches.get(subject.id))) ?? UNATTRIBUTED;
    const { tier } = computeWarmth('subject', {
      now: scope.now.toISOString(),
      last_active_at: origin.last_active_at_hour,
      completed_section_count: origin.completed_section_keys.length,
      total_sections: origin.total_sections,
      has_terminal_conversion: subject?.has_terminal ?? false,
      opted_out_at: null,
      unsubscribed_at: null,
      last_click_at: null,
      cookie_tracking_enabled: false,
    });
    return {
      isUnattributed: source.label === RESIDUAL_LABELS.unattributed,
      isDecisionBlind: blindStages.has(origin.stage_key),
      // Field by field, so that a new origin field cannot slip through to the browser.
      item: {
        email: origin.email,
        first_name: origin.first_name,
        stage_key: origin.stage_key,
        completed_section_keys: origin.completed_section_keys,
        total_sections: origin.total_sections,
        furthest_section_label: origin.furthest_section_label,
        last_active_at_hour: origin.last_active_at_hour,
        idle_hours: origin.idle_hours,
        source_bucket_key: source.bucket?.key ?? null,
        source_bucket_label: source.bucket?.label ?? null,
        placement_ref_code: source.refCode ?? undefined,
        attribution_label: source.label,
        warmth_tier: tier as IncompleteBrowserItem['warmth_tier'],
      },
    };
  });
}

type SubjectKey = Pick<IncompleteOriginItem, 'identity_namespace' | 'external_subject_id'>;
const keyOf = (key: SubjectKey): string => `${key.identity_namespace} ${key.external_subject_id}`;

async function loadSubjects(trx: TenantTx, { orgId, programId }: JoinScope, items: readonly SubjectKey[]) {
  const { rows } = await sql<SubjectKey & { id: string; is_opted_out: boolean; has_terminal: boolean }>`
    select s.id, s.identity_namespace, s.external_subject_id, s.opted_out_at is not null as is_opted_out,
      exists (
        select 1 from conversion c
        join program_stage st on st.org_id = c.org_id and st.id = c.stage_id
        where c.org_id = s.org_id and c.subject_id = s.id and c.program_id = ${programId}
          and c.current_state = 'active' and (st.is_terminal or st.is_primary_goal)
          and not st.is_decision_blind -- a warmth tier must not give a decision away
      ) as has_terminal
    from unnest(${items.map((item) => item.identity_namespace)}::text[], ${items.map((item) => item.external_subject_id)}::text[]) w(ns, ext)
    join subject s on s.org_id = ${orgId} and s.identity_namespace = w.ns and s.external_subject_id = w.ext and s.deleted_at is null
  `.execute(trx);
  return new Map(rows.map((row) => [keyOf(row), row]));
}

async function loadBlindStages(trx: TenantTx, { orgId, programId }: JoinScope): Promise<ReadonlySet<string>> {
  const stages = await trx
    .selectFrom('program_stage').select('key')
    .where('org_id', '=', orgId).where('program_id', '=', programId).where('is_decision_blind', '=', true)
    .execute();
  return new Set(stages.map(({ key }) => key));
}

/** The committed last-touch credit of each person's conversion, by subject and stage. */
async function loadCredits(trx: TenantTx, { orgId, programId }: JoinScope, subjectIds: readonly string[]): Promise<Map<string, Source>> {
  const { rows } = await sql<{
    subject_id: string; stage_key: string; credit_kind: 'attributed' | keyof typeof RESIDUAL_LABELS;
    bucket_key: string | null; bucket_label: string | null; ref_code: string | null;
  }>`
    select c.subject_id, st.key as stage_key, a.credit_kind, b.key as bucket_key, b.name as bucket_label, p.ref_code
    from program pr
    join attribution_credit a on a.org_id = pr.org_id and a.run_id = pr.active_attribution_run_id and a.view = 'last_touch'
    join conversion c on c.org_id = a.org_id and c.id = a.conversion_id
    join program_stage st on st.org_id = c.org_id and st.id = c.stage_id
    left join source_bucket b on b.org_id = a.org_id and b.id = a.source_bucket_id
    left join placement_ref p on p.org_id = a.org_id and p.id = a.placement_ref_id
    where pr.org_id = ${orgId} and pr.id = ${programId} and c.subject_id = any(${subjectIds}::uuid[])
    order by c.entered_at, c.id -- of a repeatable stage, the latest conversion wins
  `.execute(trx);
  return new Map(
    rows.map((row) => [
      `${row.subject_id} ${row.stage_key}`,
      row.credit_kind === 'attributed'
        ? sourceOf(row, 'Last touch')
        : { ...UNATTRIBUTED, label: RESIDUAL_LABELS[row.credit_kind] },
    ]),
  );
}

/**
 * For people the active run does not cover yet, by the rules of a run (see touch-row.ts and touch-path.ts of
 * @waggle/attribution): a relay counts for the link that led to it, never for the button that was clicked.
 * A nurture touch is never the last touch, and a hand-tagged link only counts for people without any other.
 */
async function loadLatestTouches(trx: TenantTx, { orgId, programId }: JoinScope, subjectIds: readonly string[]): Promise<Map<string, Source>> {
  const { rows } = await sql<{ subject_id: string; touch_rank: 0 | 1 | 2; bucket_key: string | null; bucket_label: string | null; ref_code: string | null }>`
    select distinct on (t.subject_id) t.subject_id, b.key as bucket_key, b.name as bucket_label, p.ref_code,
      case when t.touch_type = 'utm_only' then 2 when t.is_nurture then 1 else 0 end as touch_rank
    from touch t
    left join placement_ref p on p.org_id = t.org_id
      and p.id = case t.touch_type when 'relay' then t.parent_placement_ref_id when 'utm_only' then null else t.placement_ref_id end
    left join link_version v on v.org_id = t.org_id
      and v.id = case t.touch_type when 'relay' then t.parent_link_version_id when 'utm_only' then null else t.link_version_id end
    left join source_bucket b on b.org_id = t.org_id and b.id = coalesce(v.source_bucket_id, p.source_bucket_id)
    where t.org_id = ${orgId} and t.program_id = ${programId} and t.subject_id = any(${subjectIds}::uuid[])
      and (t.touch_type = 'utm_only' or (
        t.registry_status in ('verified', 'unverified') and (t.touch_type = 'relay' or t.placement_ref_id is not null)
      ))
    order by t.subject_id, touch_rank, t.arrived_at desc, t.id desc
  `.execute(trx);
  return new Map(
    rows.map((row) => {
      if (row.touch_rank === 1) return [row.subject_id, UNATTRIBUTED];
      if (row.touch_rank === 2) return [row.subject_id, { ...UNATTRIBUTED, label: RESIDUAL_LABELS.unregistered_utm }];
      if (row.bucket_key === null) return [row.subject_id, { ...UNATTRIBUTED, label: RESIDUAL_LABELS.relay_origin_unknown }];
      return [row.subject_id, sourceOf(row, 'Latest touch, not in an attribution run yet')];
    }),
  );
}

function sourceOf(row: { bucket_key: string | null; bucket_label: string | null; ref_code: string | null }, label: string): Source {
  const bucket = row.bucket_key !== null && row.bucket_label !== null ? { key: row.bucket_key, label: row.bucket_label } : null;
  return { bucket, refCode: row.ref_code, label };
}
