import { SMALL_SAMPLE_SUPPRESS_N } from '@waggle/contracts/constants';
import { CONTACT_LEAD_WARMTH_TIERS } from '@waggle/contracts/enums';
import type { TenantTx } from '@waggle/db';
import { applySuppression, computeWarmth } from '@waggle/metrics';
import { sql } from 'kysely';
import type { ContactSummary } from '../../../../../components/overview/audience';
import type { OverviewData } from '../../../../../components/overview/overview-screen';
import { loadOverview } from '../../../../api/views/_lib/overview';
import { loadProgramContext, loadRunStatus } from '../../../../api/views/_lib/program';

export async function loadOverviewPage(trx: TenantTx, orgId: string, programId: string, goalKey: string | undefined): Promise<OverviewData> {
  // The stages here leave out hidden ones, so naming one of those reads like any other unknown goal.
  const context = await loadProgramContext(trx, orgId, programId, undefined);
  const { stages } = context;
  const unknownGoal = Boolean(goalKey) && !stages.some(({ key }) => key === goalKey);
  return {
    run: await loadRunStatus(trx, context),
    overview: await loadOverview(trx, orgId, programId, unknownGoal ? undefined : goalKey || undefined),
    goals: stages.map(({ key, label }) => ({ value: key, label })),
    unknownGoal,
    contacts: await loadContacts(trx, orgId, programId),
    partners: await countPartners(trx, orgId),
  };
}

/** Counts per warmth tier. Reads no column that says who somebody is. */
async function loadContacts(trx: TenantTx, orgId: string, programId: string): Promise<ContactSummary | null> {
  const leads = await trx
    .selectFrom('contact_lead')
    .select(['opted_out_at', 'unsubscribed_at', 'last_click_at'])
    .where('org_id', '=', orgId)
    // Contacts past their retention limit do not count while they wait for the purge.
    .where((eb) => eb.or([eb('delete_by', 'is', null), eb('delete_by', '>', sql<Date>`now()`)]))
    .execute();
  if (leads.length === 0) return null;

  const program = await trx
    .selectFrom('program')
    .select(['privacy_mode', 'cookie_mode'])
    .where('org_id', '=', orgId)
    .where('id', '=', programId)
    .executeTakeFirstOrThrow();
  const trackingEnabled = program.privacy_mode === 'M2' && program.cookie_mode !== 'off';
  const now = new Date().toISOString();
  const counts = new Map<string, number>();
  for (const lead of leads) {
    const { tier } = computeWarmth('contact_lead', {
      now,
      cookie_tracking_enabled: trackingEnabled,
      last_active_at: null,
      last_click_at: lead.last_click_at?.toISOString() ?? null,
      completed_section_count: null,
      total_sections: null,
      has_terminal_conversion: false,
      opted_out_at: lead.opted_out_at?.toISOString() ?? null,
      unsubscribed_at: lead.unsubscribed_at?.toISOString() ?? null,
    });
    counts.set(tier, (counts.get(tier) ?? 0) + 1);
  }
  const row = (row_key: string, label: string, sample_n: number) => ({ row_key, label, sample_n, metrics: {}, provenance: [] });
  const rows = CONTACT_LEAD_WARMTH_TIERS.map((tier) => row(tier, tier, counts.get(tier) ?? 0));
  const table = { dimension: 'warmth_tier', metric_keys: [], rows, total: row('total', 'Total', leads.length) };
  return { trackingEnabled, tiers: applySuppression(table, SMALL_SAMPLE_SUPPRESS_N) };
}

/** Partners are organizations, so their number needs no small-group rule. Null when there are none. */
async function countPartners(trx: TenantTx, orgId: string): Promise<number | null> {
  const { count } = await trx
    .selectFrom('partner')
    .select(sql<number>`count(*)::int`.as('count'))
    .where('org_id', '=', orgId)
    .executeTakeFirstOrThrow();
  return count || null;
}
