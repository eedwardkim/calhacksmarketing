import { loadAccess, outreachDenial } from '@waggle/auth/access';
import { COOLDOWN_MIN_H, REMINDER_MAX_PER_PROGRAM } from '@waggle/contracts/constants';
import type { TenantTx } from '@waggle/db';
import { computeReconciliationStrip, type ReconciliationStrip, type StripAccount } from '@waggle/metrics';
import { sql } from 'kysely';
import { type IncompleteEnv, loadOriginBinding } from '../../app/api/incomplete/access';
import { decideGate, type Gate, type GateInput } from './gate';

export interface StageOption {
  key: string;
  label: string;
  sections: { key: string; label: string }[];
}

export interface IncompletePageData {
  gate: Gate;
  strip: ReconciliationStrip;
  asOf: string;
  stages: StageOption[];
  buckets: { key: string; name: string }[];
}

interface Scope {
  orgId: string;
  userId: string;
  programId: string;
  manifests: GateInput['manifests'];
  now: Date;
}

/** Totals and settings from our own database. Contact data is never read here; the browser asks for it separately. */
export async function loadIncompletePage(
  trx: TenantTx, env: Pick<IncompleteEnv, 'INCOMPLETE_ALLOWED_ORG_ID' | 'INCOMPLETE_ALLOWED_CONNECTION_ID'>, scope: Scope,
): Promise<IncompletePageData> {
  const { orgId, userId, programId, manifests, now } = scope;
  const access = await loadAccess(trx, orgId, userId, programId);
  const gate = decideGate({
    manifests, denial: outreachDenial(access, false), exportDenial: outreachDenial(access, true), binding: await loadOriginBinding(trx, env, orgId, programId),
  });
  return {
    gate,
    strip: computeReconciliationStrip(await loadAccounts(trx, scope), now.toISOString()),
    asOf: now.toISOString(),
    stages: gate.kind === 'people' ? await loadStages(trx, orgId, programId) : [],
    buckets:
      gate.kind === 'people'
        ? await trx.selectFrom('source_bucket').select(['key', 'name']).where('org_id', '=', orgId).where('program_id', '=', programId).orderBy('sort_order').orderBy('key').execute()
        : [],
  };
}

/** One row per account of the program. Stages that are hidden from reviewers do not move anyone to another level. */
async function loadAccounts(trx: TenantTx, { orgId, programId, now }: Scope): Promise<StripAccount[]> {
  const { rows } = await sql<Omit<StripAccount, 'last_active_at'> & { last_active_at: Date | null }>`
    with stage_state as (
      select c.subject_id, st.is_terminal or st.is_primary_goal as is_goal,
        bool_or(c.current_state = 'active') as is_active,
        bool_or(c.current_state in ('withdrawn', 'declined', 'reversed')) as was_ended,
        -- Entering a stage with sections is an activity, even before the first section is reported.
        max(coalesce(c.last_active_at, case when st.supports_section_progress then c.entered_at end)) as last_active_at
      from conversion c
      join program_stage st on st.org_id = c.org_id and st.id = c.stage_id
      join program p on p.org_id = c.org_id and p.id = c.program_id
      where c.org_id = ${orgId} and c.program_id = ${programId} and not (p.decision_blindness_enabled and st.is_decision_blind)
      group by c.subject_id, st.id, st.is_terminal, st.is_primary_goal
    ), progress as (
      select subject_id, bool_or(is_goal and is_active) as is_completed, bool_or(was_ended and not is_active) as is_ended, max(last_active_at) as last_active_at
      from stage_state group by subject_id
    ), reminders as (
      select e.subject_id,
        (array_agg(e.payload_json ->> 'arm' order by e.occurred_at desc, e.id desc))[1] = 'holdout' as is_holdout,
        count(*) filter (where e.payload_json ->> 'arm' = 'sent') >= ${REMINDER_MAX_PER_PROGRAM}
          or coalesce(max(e.occurred_at) filter (where e.payload_json ->> 'arm' = 'sent') > ${now}::timestamptz - make_interval(hours => ${COOLDOWN_MIN_H}), false) as is_excluded
      from event e
      where e.org_id = ${orgId} and e.program_id = ${programId} and e.event_type = 'reminder.assigned' and e.subject_id is not null
      group by e.subject_id
    )
    select coalesce(pr.is_completed, false) as has_terminal_conversion, coalesce(pr.is_ended, false) as is_withdrawn_declined_or_reversed,
      s.opted_out_at is not null as is_opted_out, coalesce(r.is_holdout, false) as is_holdout, coalesce(r.is_excluded, false) as is_cooldown_or_excluded,
      pr.last_active_at
    from subject s
    left join progress pr on pr.subject_id = s.id
    left join reminders r on r.subject_id = s.id
    where s.org_id = ${orgId} and s.deleted_at is null
      and (
        s.first_seen_program_id = ${programId} or pr.subject_id is not null
        or exists (select 1 from touch t where t.org_id = s.org_id and t.subject_id = s.id and t.program_id = ${programId})
      )
  `.execute(trx);
  return rows.map((row) => ({ ...row, last_active_at: row.last_active_at?.toISOString() ?? null }));
}

/** Stages somebody can be stuck in: not the goal itself, and none that is hidden from reviewers. */
async function loadStages(trx: TenantTx, orgId: string, programId: string): Promise<StageOption[]> {
  const stages = await trx
    .selectFrom('program_stage').select(['id', 'key', 'label'])
    .where('org_id', '=', orgId).where('program_id', '=', programId)
    .where('is_terminal', '=', false).where('is_primary_goal', '=', false).where('is_decision_blind', '=', false)
    .orderBy('position').execute();
  const sections = await trx
    .selectFrom('program_stage_section').select(['stage_id', 'section_key', 'label'])
    .where('org_id', '=', orgId).where('program_id', '=', programId)
    .orderBy('position').execute();
  return stages.map(({ id, key, label }) => ({
    key, label, sections: sections.filter((section) => section.stage_id === id).map((section) => ({ key: section.section_key, label: section.label })),
  }));
}
