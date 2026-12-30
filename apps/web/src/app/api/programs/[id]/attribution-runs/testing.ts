import { createAttributionEnginePort } from '@waggle/attribution';
import type { AttributionCreditRow } from '@waggle/contracts/domain';
import type { AttributionView } from '@waggle/contracts/enums';
import type { AttributionEnginePort, RateLimitPort } from '@waggle/contracts/ports';
import { v7 as uuidv7 } from 'uuid';
import { call, type CallOptions, type Harness, idOf, NO_LIMIT, type TenantName, TENANTS } from '../../_shared/testing';
import { createLinkHandlers } from '../../../links/handlers';
import { linkBody } from '../../../links/testing';
import { createAttributionRunHandlers } from './handlers';

// Test support for the attribution runs. No route imports it.

type Row = Record<string, unknown>;

/** Every conversion happens at this instant unless a test says otherwise. A clock change lies within 30 days before it. */
export const ENTERED = '2026-11-15T12:00:00.000Z';
const DAY_MS = 86_400_000;
export const daysBefore = (days: number, from = ENTERED) => new Date(Date.parse(from) - days * DAY_MS).toISOString();
/** The smallest steps that PostgreSQL can store. Both expect whole milliseconds. */
export const microBefore = (iso: string) => new Date(Date.parse(iso) - 1).toISOString().replace('Z', '999Z');
export const microAfter = (iso: string) => iso.replace('Z', '001Z');

/** Rows of one tenant, written as migrator but with every constraint in force. */
export function arrange(harness: Harness, tenant: TenantName) {
  const orgId = TENANTS[tenant].org_id;
  const programId = idOf(tenant, 'program');

  async function insert(table: string, row: Row): Promise<string> {
    const all: Row = { org_id: orgId, id: uuidv7(), ...row };
    const columns = Object.keys(all);
    const places = columns.map((_, i) => `$${i + 1}`);
    await harness.sql(orgId, `insert into ${table} (${columns.join(', ')}) values (${places.join(', ')})`, Object.values(all));
    return all.id as string;
  }

  const subject = (id = uuidv7()) =>
    insert('subject', { id, identity_namespace: 'origin', external_subject_id: `v1_${id}`, hmac_key_version: 1, first_seen_program_id: programId });

  return {
    insert,
    subject,
    /** A stored click on the tenant's default link that is not a nurture link. */
    touch: (subjectId: string, arrivedAt: string, overrides: Row = {}) =>
      insert('touch', {
        program_id: programId, subject_id: subjectId, placement_ref_id: defaultLink(tenant).placement, touch_type: 'click', touch_class: 'click',
        click_origin: 'edge_redirect', carried_by: 'url', ref_integrity: 'registry_bare', registry_status: 'verified', is_nurture: false,
        arrived_at: arrivedAt, bound_at: arrivedAt, ...overrides,
      }),
    utmTouch: (subjectId: string, arrivedAt: string) =>
      insert('touch', {
        program_id: programId, subject_id: subjectId, touch_type: 'utm_only', touch_class: 'click', click_origin: 'origin_arrival', carried_by: 'url',
        ref_integrity: 'utm_only', registry_status: 'unverified', is_nurture: false, utm_json: { source: 'forum', medium: 'post' },
        arrived_at: arrivedAt, bound_at: arrivedAt,
      }),
    /** The primary goal, reached at ENTERED. */
    conversion: (subjectId: string, overrides: Row = {}) =>
      insert('conversion', {
        program_id: programId, subject_id: subjectId, stage_id: idOf(tenant, 'program_stage', { is_primary_goal: true }), instance_key: 'order-1',
        entered_at: ENTERED, current_state: 'active', ...overrides,
      }),
    /** A link made in one bucket and campaign, and moved to another bucket and no campaign afterwards. */
    movedLink: async (from: string, to: string) => {
      const campaign = await insert('campaign', {
        program_id: programId, key: `c-${uuidv7()}`, name: 'Launch', starts_at: '2026-10-01T00:00:00Z', ends_at: '2026-12-01T00:00:00Z',
      });
      const { status, body } = await call(createLinkHandlers(harness.deps).collection.POST, {
        caller: { tenant, role: 'owner' }, body: linkBody(tenant, { source_bucket_id: from, campaign_id: campaign }),
      });
      if (status !== 201) throw new Error(`the link was not created: ${status} ${JSON.stringify(body)}`);
      const placement = body.id as string;
      const [version] = await harness.sql<{ id: string }>(orgId, 'select id from link_version where placement_ref_id = $1', [placement]);
      await harness.sql(orgId, 'update placement_ref set source_bucket_id = $1, campaign_id = null where id = $2', [to, placement]);
      return { placement, version: version?.id, campaign };
    },
  };
}

export function defaultLink(tenant: TenantName) {
  const placement = idOf(tenant, 'placement_ref', { is_nurture: false });
  const row = TENANTS[tenant].tables.find(({ table }) => table === 'placement_ref')?.rows.find(({ id }) => id === placement);
  return { placement, bucket: row?.source_bucket_id as string };
}

export function run(
  harness: Harness, tenant: TenantName, options: CallOptions = {}, engine: AttributionEnginePort = createAttributionEnginePort(), rateLimit: RateLimitPort = NO_LIMIT,
) {
  const { POST } = createAttributionRunHandlers({ ...harness.deps, attribution: engine, rateLimit });
  return call(POST, { caller: { tenant, role: 'marketer' }, id: idOf(tenant, 'program'), body: {}, ...options });
}

export type Credit = Pick<
  AttributionCreditRow, 'view' | 'credit_kind' | 'touch_id' | 'source_bucket_id' | 'placement_ref_id' | 'campaign_id' | 'credit_micros'
>;

/** Credits of one conversion in the program's active run, the only one that readers follow. Earliest touch first. */
export async function creditsOf(harness: Harness, tenant: TenantName, conversionId: string): Promise<Record<AttributionView, Omit<Credit, 'view'>[]>> {
  const rows = await harness.sql<Credit>(
    TENANTS[tenant].org_id,
    `select c.view, c.credit_kind, c.touch_id, c.source_bucket_id, c.placement_ref_id, c.campaign_id, c.credit_micros
     from attribution_credit c join program p on p.org_id = c.org_id and p.active_attribution_run_id = c.run_id
     left join touch t on t.org_id = c.org_id and t.id = c.touch_id
     where c.conversion_id = $1 order by t.arrived_at, t.id`,
    [conversionId],
  );
  const byView = {} as Record<AttributionView, Omit<Credit, 'view'>[]>;
  for (const { view, ...credit } of rows) (byView[view] ??= []).push(credit);
  return byView;
}
