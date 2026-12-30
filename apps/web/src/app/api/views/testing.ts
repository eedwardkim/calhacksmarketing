import { createAttributionEnginePort } from '@waggle/attribution';
import { DISABLED_MANIFEST } from '@waggle/connector-sdk';
import { type LinkInspectorDto, LinkInspectorDtoSchema, type LinksTableDto, LinksTableDtoSchema, type OverviewDto, OverviewDtoSchema } from '@waggle/contracts/dtos';
import { v7 as uuidv7 } from 'uuid';
import { expect } from 'vitest';
import { createLinkHandlers } from '../links/handlers';
import { linkBody } from '../links/testing';
import { createAttributionRunHandlers } from '../programs/[id]/attribution-runs/handlers';
import { call, type Harness, NO_LIMIT, type TenantName, TENANTS } from '../programs/_shared/testing';
import { createViewHandlers } from './handlers';

// Test support for the view routes. No route imports it.

/** When conversions happen, unless a test says otherwise. */
export const AT = '2026-10-01T12:00:00Z';
const HOUR_MS = 3_600_000;
const CURRENCY: Record<TenantName, string> = { hive: 'USD', nonHive: 'EUR' };

/** `signed_up` is not funnel eligible, `ordered` is the primary goal and repeatable. */
const STAGES = [
  { key: 'signed_up', label: 'Signed up', position: 1, funnel: false, goal: false, repeatable: false },
  { key: 'started', label: 'Started', position: 2, funnel: true, goal: false, repeatable: false },
  { key: 'ordered', label: 'Ordered', position: 3, funnel: true, goal: true, repeatable: true },
  { key: 'attended', label: 'Attended', position: 4, funnel: true, goal: false, repeatable: false },
] as const;
type StageKey = (typeof STAGES)[number]['key'];
type BucketKey = 'alpha' | 'beta' | 'gamma';

export interface TouchSpec {
  link?: string;
  /** Before the conversion. */
  hours: number;
  origin?: 'edge_redirect' | 'origin_arrival' | 'none';
  nurture?: boolean;
  utm?: { source: string; medium: string };
  /** A relay whose parent did not validate. */
  relay?: boolean;
}

/** A program of its own for each test, so that no test sees another one's numbers. */
export async function createProgram(harness: Harness, { tenant = 'hive', timezone = 'UTC' }: { tenant?: TenantName; timezone?: string } = {}) {
  const orgId = TENANTS[tenant].org_id;
  const currency = CURRENCY[tenant];
  const caller = { tenant, role: 'marketer' as const };
  const id = uuidv7();
  const stage = Object.fromEntries(STAGES.map(({ key }) => [key, uuidv7()])) as Record<StageKey, string>;
  const bucket: Record<BucketKey, string> = { alpha: uuidv7(), beta: uuidv7(), gamma: uuidv7() };

  /** Inserts one row; every tenant table starts with the same column. */
  const insert = (table: string, row: Record<string, unknown>) => {
    const columns = Object.entries({ org_id: orgId, ...row }).filter(([, value]) => value !== undefined);
    return harness.sql(
      orgId,
      `insert into ${table} (${columns.map(([name]) => name).join(', ')}) values (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
      columns.map(([, value]) => value),
    );
  };

  await insert('program', { id, slug: `p-${id}`, name: 'Synthetic program', timezone, currency, audience_age_policy: 'adult_18_plus' });
  for (const { key, label, position, funnel, goal, repeatable } of STAGES) {
    await insert('program_stage', {
      id: stage[key], program_id: id, key, label, position, stage_kind: 'custom', is_terminal: false, is_primary_goal: goal, is_reversible: true,
      is_funnel_eligible: funnel, is_repeatable: repeatable, is_decision_blind: false, supports_section_progress: false,
      entry_semantics: repeatable ? 'repeatable' : 'first_entry_only',
    });
  }
  for (const [i, [key, bucketId]] of Object.entries(bucket).entries()) {
    await insert('source_bucket', { id: bucketId, program_id: id, key, name: `Bucket ${key}`, channel_group: 'Social', sort_order: i });
  }

  const connectionId = uuidv7();
  await insert('connection', {
    id: connectionId, program_id: id, connector_type: 'webhook-generic', display_name: 'Synthetic origin', status: 'active',
    capability_manifest_json: { ...DISABLED_MANIFEST, supports_edge_wrap: true, supports_arrival_logging: true, data_provenance_class: 'first_party' },
  });

  const views = createViewHandlers(harness.deps);
  const read = async (handler: Parameters<typeof call>[0], options: { query?: Record<string, string>; id?: string }): Promise<unknown> => {
    const { status, body } = await call(handler, { caller, ...options });
    expect(status).toBe(200);
    return body;
  };
  const goalQuery = (goal?: string): Record<string, string> => (goal === undefined ? {} : { goal });

  return {
    id, orgId, tenant, caller, stage, bucket, connectionId, insert,

    /** A connection of the whole organization. It counts for every program, so the caller has to remove it again. */
    async orgWideConnection(provenance: string, row: Record<string, unknown> = {}): Promise<{ id: string; remove: () => Promise<unknown> }> {
      const orgWideId = uuidv7();
      await insert('connection', {
        id: orgWideId, program_id: null, connector_type: 'webhook-generic', display_name: 'Synthetic organization feed', status: 'active',
        capability_manifest_json: { ...DISABLED_MANIFEST, data_provenance_class: provenance }, ...row,
      });
      return { id: orgWideId, remove: () => harness.sql(orgId, 'delete from connection where id = $1', [orgWideId]) };
    },

    /** Creates a link through its own route, with its binding and first version. */
    async link(key: BucketKey, overrides: Record<string, unknown> = {}): Promise<{ id: string; ref_code: string }> {
      const body = linkBody(tenant, { program_id: id, source_bucket_id: bucket[key], label: `Link ${key}`, ...overrides });
      const response = await call(createLinkHandlers(harness.deps).collection.POST, { caller, body });
      expect(response.status).toBe(201);
      return response.body;
    },

    clicks: (row: Record<string, unknown>) =>
      insert('rollup_daily', { id: uuidv7(), program_id: id, day: '2026-10-01', click_origin: 'edge_redirect', provenance: 'edge_measured', ...row }),

    cost: (row: Record<string, unknown>) =>
      insert('cost_entry', {
        id: uuidv7(), program_id: id, period_start: '2026-10-01', period_end: '2026-10-31', entry_kind: 'actual', allocation_mode: 'additive',
        cash_cents: 0, labor_minutes: 0, currency, provenance: 'client_supplied', ...row,
      }),

    originTotal: (day: string, active: Record<string, number>) =>
      insert('origin_daily_total', {
        program_id: id, day, connector_id: connectionId, timezone, sent_at: `${day}T23:59:59Z`, arrivals_count: 0, binds_count: 0,
        opt_outs_count: 0, error_counts_json: {}, stage_counts_json: Object.fromEntries(Object.entries(active).map(([key, n]) => [key, { active: n }])),
      }),

    /** `count` new subjects with the same history. Each converts `instances` times. */
    async convert({ stage: key = 'ordered', count, touches = [], instances = 1, at = AT, state = 'active' }: {
      stage?: StageKey; count: number; touches?: TouchSpec[]; instances?: number; at?: string; state?: string;
    }): Promise<void> {
      const subjects = Array.from({ length: count }, () => uuidv7());
      await harness.sql(
        orgId,
        `insert into subject (org_id, id, identity_namespace, external_subject_id, hmac_key_version, first_seen_program_id)
         select $1, s, 'origin', 'v1_' || s, 1, $2 from unnest($3::uuid[]) s`,
        [orgId, id, subjects],
      );
      for (const { link = null, hours, origin = 'edge_redirect', nurture = false, utm = null, relay = false } of touches) {
        await harness.sql(
          orgId,
          `insert into touch (org_id, id, program_id, subject_id, placement_ref_id, touch_type, touch_class, click_origin, carried_by, ref_integrity,
             registry_status, is_nurture, utm_json, arrived_at, bound_at)
           select $1, t.id, $2, t.subject_id, $5, $6, 'click', $7, 'url', $8, 'verified', $9, $10, $11, $11
           from unnest($3::uuid[], $4::uuid[]) t(id, subject_id)`,
          [
            orgId, id, subjects.map(() => uuidv7()), subjects, link, relay ? 'relay' : utm ? 'utm_only' : 'click', origin,
            utm ? 'utm_only' : 'registry_bare', nurture, utm, new Date(Date.parse(at) - hours * HOUR_MS).toISOString(),
          ],
        );
      }
      for (let i = 1; i <= instances; i += 1) {
        await harness.sql(
          orgId,
          `insert into conversion (org_id, id, program_id, subject_id, stage_id, instance_key, occurrence_seq, entered_at, current_state)
           select $1, c.id, $2, c.subject_id, $5, $6, $7, $8, $9 from unnest($3::uuid[], $4::uuid[]) c(id, subject_id)`,
          [orgId, id, subjects.map(() => uuidv7()), subjects, stage[key], `order-${i}`, i, at, state],
        );
      }
    },

    async attribute(windowDays?: number): Promise<string> {
      const { POST } = createAttributionRunHandlers({ ...harness.deps, attribution: createAttributionEnginePort(), rateLimit: NO_LIMIT });
      const { status, body } = await call(POST, { caller, id, body: windowDays === undefined ? {} : { window_days: windowDays } });
      expect(status).toBe(201);
      return body.attribution_run_id;
    },

    links: async (goal?: string): Promise<LinksTableDto> =>
      LinksTableDtoSchema.parse(await read(views.links.GET, { query: { program_id: id, ...goalQuery(goal) } })),
    overview: async (goal?: string): Promise<OverviewDto> =>
      OverviewDtoSchema.parse(await read(views.overview.GET, { query: { program_id: id, ...goalQuery(goal) } })),
    inspect: async (linkId: string, goal?: string): Promise<LinkInspectorDto> =>
      LinkInspectorDtoSchema.parse(await read(views.link.GET, { id: linkId, query: goalQuery(goal) })),
  };
}
export type TestProgram = Awaited<ReturnType<typeof createProgram>>;
