import type { EdgeBatchItem } from '@waggle/contracts/ingest';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { v7 as uuidv7 } from 'uuid';
import { ingestEdgeItems } from './batch';
import { ALL_CAPABILITIES, bind, createIngestHarness, type GoldenTenant, type IngestHarness, loadTenant, mintRef, NOON, VECTORS } from './testing/harness';

const demo = loadTenant('org_hive_demo');
const other = loadTenant('org_non_hive');
const HOST = '01940000-0000-7000-8003-0000000000aa';
let h: IngestHarness;

beforeAll(async () => {
  h = await createIngestHarness(inject('templateDatabase'), [demo, other]);
  await h.setManifest(demo, ALL_CAPABILITIES);
});
afterAll(() => h.close());
afterEach(async () => {
  vi.restoreAllMocks();
  for (const { orgId } of [demo, other]) for (const table of ['event', 'event_dedupe', 'rollup_daily', 'touch']) await h.sql(orgId, `delete from ${table}`);
  await h.sql(demo.orgId, 'truncate edge_unknown_ref_daily');
});

const click = (tenant: GoldenTenant, over: Partial<EdgeBatchItem> = {}) => ({
  event_id: uuidv7(), org_id: tenant.orgId, program_id: tenant.programId, host_id: HOST, placement_ref_id: tenant.placementId, ref_code: tenant.refCode,
  click_id: VECTORS.click_id, is_nurture: tenant === other, click_origin: 'edge_redirect', ref_integrity: 'signed_click', registry_status: 'verified',
  traffic_class: 'human', device_class: 'mobile', via_ref: null, carry: false, occurred_at: NOON, ...over,
});
const miss = (over: Record<string, unknown> = {}) => ({
  ...click(demo), org_id: null, program_id: null, placement_ref_id: null, click_id: null, ref_integrity: null, registry_status: 'unverified', ref_code: 'ZZZZZZZ', ...over,
});
const push = (items: readonly unknown[]) => ingestEdgeItems(h.db, { batchId: uuidv7(), receivedAt: '2026-12-01T00:00:00.000Z' }, items);
const reasons = async (items: readonly unknown[]) => (await push(items)).results.map((result) => result.reason_code);

describe('matched clicks', () => {
  it('stores clicks of several tenants in one push, each in its own tenant', async () => {
    expect(await reasons([click(demo), click(other)])).toEqual(['ok', 'ok']);
    for (const tenant of [demo, other]) {
      expect(await h.sql(tenant.orgId, 'select * from event')).toMatchObject([{
        event_type: 'arrival', provenance: 'edge_measured', click_origin: 'edge_redirect', carry: false, connector_id: null, subject_id: null,
        ref_code: tenant.refCode, click_id: VECTORS.click_id, link_version_id: tenant.linkVersionId,
      }]);
      expect(await h.sql(tenant.orgId, 'select edge_clicks::int, origin_arrivals::int, provenance, click_origin, placement_ref_id from rollup_daily')).toEqual([
        { edge_clicks: 1, origin_arrivals: 0, provenance: 'edge_measured', click_origin: 'edge_redirect', placement_ref_id: tenant.placementId },
      ]);
    }
  });

  it('changes nothing when the queue delivers a click twice', async () => {
    const item = click(demo);
    expect(await reasons([item, item])).toEqual(['ok', 'duplicate_event']);
    expect(await reasons([{ ...item, event_id: uuidv7() }])).toEqual(['duplicate_event']);
    expect(await h.sql(demo.orgId, 'select edge_clicks::int from rollup_daily')).toEqual([{ edge_clicks: 1 }]);
  });

  it('refuses ids that do not belong together, without telling them apart', async () => {
    expect(await reasons([
      click(demo, { placement_ref_id: other.placementId }), click(demo, { program_id: other.programId }), click(demo, { ref_code: other.refCode }),
      click(demo, { org_id: '01940000-0000-7000-8000-0000000000ff' }), click(other, { org_id: demo.orgId }),
    ])).toEqual(Array.from({ length: 5 }, () => 'forbidden_scope'));
  });

  it('refuses clicks for a suspended organization', async () => {
    await h.sql(other.orgId, `update organization set status = 'suspended' where id = $1`, [other.orgId]);
    try {
      expect(await reasons([click(other), click(demo)])).toEqual(['forbidden_scope', 'ok']);
    } finally {
      await h.sql(other.orgId, `update organization set status = 'active' where id = $1`, [other.orgId]);
    }
  });

  it('applies a retirement to the clicks the edge still served', async () => {
    await h.sql(demo.orgId, `update placement_ref set status = 'retired', retired_at = $2 where id = $1`, [demo.placementId, NOON]);
    try {
      expect(await reasons([click(demo), click(demo, { occurred_at: '2026-10-01T11:59:59.999Z' })])).toEqual(['retired_ref', 'ok']);
    } finally {
      await h.sql(demo.orgId, `update placement_ref set status = 'active', retired_at = null where id = $1`, [demo.placementId]);
    }
  });

  it('never accepts a carry, a foreign origin or a self-declared provenance', async () => {
    expect(await reasons([{ ...click(demo), carry: true }, { ...click(demo), click_origin: 'origin_arrival' }, { ...click(demo), provenance: 'first_party' }, { ...click(demo), org_id: null }]))
      .toEqual(Array.from({ length: 4 }, () => 'invalid_schema'));
  });

  it('does not add an origin arrival when the clicked link is bound', async () => {
    const ref = mintRef(h.env, demo, { clickId: VECTORS.click_id });
    expect(await reasons([click(demo)])).toEqual(['ok']);
    expect(await h.reasons(demo, [bind(1, ref)])).toEqual(['ok']);
    expect(await h.sql(demo.orgId, 'select sum(edge_clicks)::int as edge, sum(origin_arrivals)::int as origin, sum(carry_hits)::int as carry from rollup_daily')).toEqual([{ edge: 1, origin: 0, carry: 0 }]);
  });

  it('counts people and not robots', async () => {
    expect(await reasons([click(demo, { traffic_class: 'bot', click_id: '0000000000a1' }), click(demo, { traffic_class: 'preview', click_id: '0000000000a2' })])).toEqual(['ok', 'ok']);
    expect(await h.sql(demo.orgId, 'select 1 from event')).toHaveLength(2);
    expect(await h.sql(demo.orgId, 'select 1 from rollup_daily')).toEqual([]);
  });
});

describe('unknown codes', () => {
  const counts = () => h.sql(demo.orgId, 'select host_id, day::text, hit_count::int from edge_unknown_ref_daily order by day');

  it('are counted per host and UTC day, and never written into a tenant', async () => {
    const repeated = miss();
    expect(await reasons([miss(), miss({ occurred_at: '2026-10-01T23:59:59Z' }), miss({ occurred_at: '2026-10-02T00:00:00Z' }), repeated, repeated, click(demo)]))
      .toEqual(['ok', 'ok', 'ok', 'ok', 'duplicate_event', 'ok']);
    expect(await counts()).toEqual([{ host_id: HOST, day: '2026-10-01', hit_count: 3 }, { host_id: HOST, day: '2026-10-02', hit_count: 1 }]);
    await reasons([miss()]);
    expect((await counts())[0]?.hit_count).toBe(4);
    for (const { orgId } of [demo, other]) {
      expect(await h.sql(orgId, `select 1 from event where ref_code = 'ZZZZZZZ'`)).toEqual([]);
      expect(await h.sql(orgId, 'select 1 from rollup_daily where unknown_ref_hits > 0')).toEqual([]);
    }
  });

  it('may not smuggle in tenant fields or times outside the tracked range', async () => {
    expect(await reasons([miss({ click_id: VECTORS.click_id }), miss({ is_nurture: true }), miss({ occurred_at: '2027-01-01T00:00:00Z' })])).toEqual(['invalid_schema', 'invalid_schema', 'future_timestamp']);
    expect(await counts()).toEqual([]);
  });
});
