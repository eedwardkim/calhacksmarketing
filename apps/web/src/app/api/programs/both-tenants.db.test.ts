import { createAttributionEnginePort } from '@waggle/attribution';
import { LinkInspectorDtoSchema, type LinkRow, LinksTableDtoSchema, OverviewDtoSchema, ProgramSettingsSchema } from '@waggle/contracts/dtos';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCostHandlers } from '../costs/handlers';
import { createLinkHandlers } from '../links/handlers';
import { createViewHandlers } from '../views/handlers';
import { createAttributionRunHandlers } from './[id]/attribution-runs/handlers';
import { call, createHarness, type Harness, idOf, NO_LIMIT, TENANTS } from './_shared/testing';
import { createProgramHandlers } from './handlers';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const SETUPS = [
  { tenant: 'hive', bucket: 'club_partners', path: '/apply/partners', goal: 'submitted', currency: 'USD', timezone: 'America/Los_Angeles' },
  { tenant: 'nonHive', bucket: 'product_hunt', path: '/tickets/launch', goal: 'purchased', currency: 'EUR', timezone: 'Europe/Berlin' },
] as const;

describe.each(SETUPS)('$tenant: from a new link to its attributed cost', ({ tenant, bucket, path, goal, currency, timezone }) => {
  const orgId = TENANTS[tenant].org_id;
  const programId = idOf(tenant, 'program');
  const bucketId = idOf(tenant, 'source_bucket', { key: bucket });
  const caller = { tenant, role: 'marketer' as const };
  let linkId: string;

  it('lists the program with its settings', async () => {
    const { status, body, headers } = await call(createProgramHandlers(harness.deps).collection.GET, { caller });
    expect(status).toBe(200);
    expect(headers.get('cache-control')).toBe('no-store');
    const settings = body.items.map((item: unknown) => ProgramSettingsSchema.parse(item)).find((item: { id: string }) => item.id === programId);
    expect(settings).toMatchObject({ currency, timezone });
  });

  it('creates a wrapped link together with its binding and first version', async () => {
    const { status, body } = await call(createLinkHandlers(harness.deps).collection.POST, {
      caller,
      body: {
        program_id: programId,
        source_bucket_id: bucketId,
        label: 'Launch post',
        destination_id: idOf(tenant, 'destination'),
        published_form: 'wrapped',
        host_id: idOf(tenant, 'host'),
        schedule_json: { open: { destination_id: idOf(tenant, 'destination'), path_override: path } },
      },
    });
    expect(status).toBe(201);
    linkId = body.id;
    expect(body.bindings).toHaveLength(1);
    expect(body.bindings[0]).toMatchObject({ code: body.ref_code, code_kind: 'canonical', status: 'active', version: 1 });
    expect(Object.keys(body.bindings[0].schedule_json).sort()).toEqual(['closed', 'event_live', 'open', 'post_event', 'pre_open']);
    const versions = await harness.sql(orgId, 'select version, destination_url, effective_to from link_version where placement_ref_id = $1', [linkId]);
    expect(versions).toEqual([{ version: 1, destination_url: `https://origin.example.invalid${path}`, effective_to: null }]);
  });

  it('attributes conversions and shows cost as unavailable until there is one', async () => {
    const stageId = idOf(tenant, 'program_stage', { key: goal });
    for (const clicked of [true, true, false]) {
      const subjectId = uuidv7();
      await harness.sql(
        orgId,
        `insert into subject (org_id, id, identity_namespace, external_subject_id, hmac_key_version, first_seen_program_id) values ($1, $2, 'origin', $3, 1, $4)`,
        [orgId, subjectId, `v1_${subjectId}`, programId],
      );
      if (clicked) {
        await harness.sql(
          orgId,
          `insert into touch (org_id, id, program_id, subject_id, placement_ref_id, touch_type, touch_class, click_origin, carried_by, ref_integrity,
             registry_status, is_nurture, arrived_at, bound_at)
           values ($1, $2, $3, $4, $5, 'click', 'click', 'edge_redirect', 'url', 'registry_bare', 'verified', false, '2026-10-01T10:00:00Z', '2026-10-01T10:00:00Z')`,
          [orgId, uuidv7(), programId, subjectId, linkId],
        );
      }
      await harness.sql(
        orgId,
        `insert into conversion (org_id, id, program_id, subject_id, stage_id, instance_key, entered_at, current_state)
         values ($1, $2, $3, $4, $5, 'order-1', '2026-10-01T12:00:00Z', 'active')`,
        [orgId, uuidv7(), programId, subjectId, stageId],
      );
    }

    const run = createAttributionRunHandlers({ ...harness.deps, attribution: createAttributionEnginePort(), rateLimit: NO_LIMIT });
    expect(await call(run.POST, { caller, id: programId, body: {} })).toMatchObject({ status: 201, body: { window_days: 30, conversion_count: 3 } });

    const table = LinksTableDtoSchema.parse((await call(createViewHandlers(harness.deps).links.GET, { caller, query: { program_id: programId } })).body);
    expect(table).toMatchObject({ goal_stage_key: goal, currency, timezone });
    const link = table.rows.find((row) => row.id === linkId);
    expect(link).toMatchObject({ first_touch_conversions: 2, last_touch_conversions: 2, cost_status: 'uncosted', loaded_cents: null });
    expect(table.rows.slice(-2).map((row: LinkRow) => [row.row_kind, row.last_touch_conversions])).toEqual([['unattributed', 1], ['total', 3]]);
  });

  it('records a cash cost in the program currency and shows it on the link', async () => {
    const { status, body } = await call(createCostHandlers(harness.deps).collection.POST, {
      caller,
      body: {
        program_id: programId, scope_kind: 'placement_ref', placement_ref_id: linkId, period_start: '2026-10-01', period_end: '2026-10-31',
        entry_kind: 'actual', cash_cents: 2500,
      },
    });
    expect(status).toBe(201);
    expect(body).toMatchObject({ entry: { currency, loaded_cents: 2500, labor_rate_cents_snapshot: null }, superseded_ids: [], subset_period_warning: false });
    const inspector = LinkInspectorDtoSchema.parse((await call(createViewHandlers(harness.deps).link.GET, { caller, id: linkId })).body);
    expect(inspector.cost).toMatchObject({ status: 'actual', loaded_cents: 2500, currency });
    expect(inspector.short_url).toMatch(/^https:\/\/[a-z-]+\.example\.invalid\/[0-9A-Z]{7}$/);
  });

  it('hides three conversions on the overview', async () => {
    const overview = OverviewDtoSchema.parse((await call(createViewHandlers(harness.deps).overview.GET, { caller, query: { program_id: programId } })).body);
    expect(overview.now.goal_conversions).toBeNull();
    expect(overview.attribution.every((row) => row.first_touch_credit_micros === null && row.last_touch_credit_micros === null)).toBe(true);
    expect(overview.cost).toMatchObject({ status: 'actual', loaded_cents: 2500, partial_cost: true });
  });
});

describe('tenant isolation', () => {
  const foreign = { id: idOf('nonHive', 'program'), orgId: TENANTS.nonHive.org_id };

  it('refuses an organization the caller has no role in, whether or not the item exists', async () => {
    const { item } = createProgramHandlers(harness.deps);
    expect((await call(item.GET, { id: foreign.id, orgId: foreign.orgId })).status).toBe(403);
    expect((await call(item.GET, { id: uuidv7(), orgId: foreign.orgId })).status).toBe(403);
  });

  it("finds nothing of another tenant under the caller's own organization", async () => {
    expect((await call(createProgramHandlers(harness.deps).item.GET, { id: foreign.id })).status).toBe(404);
    expect((await call(createViewHandlers(harness.deps).links.GET, { query: { program_id: foreign.id } })).status).toBe(404);
  });
});
