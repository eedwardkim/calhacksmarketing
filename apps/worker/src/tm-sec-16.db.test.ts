import type { SealedInput, SealedRollupPayload } from '@waggle/contracts/domain';
import type { Provenance } from '@waggle/contracts/enums';
import { sealedRollupChecksum } from '@waggle/governance';
import { ALL_CAPABILITIES, bind, loadTenant, mintRef, stage } from '@waggle/ingest/testing/harness';
import { randomBytes } from 'node:crypto';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { sealProgramCycle } from './tasks/cycle-seal';
import { createWorkerHarness, insertRow, type WorkerHarness } from './testing/harness';

// TM-SEC-16 and GF-19: provider-restricted data has to expire, so it must not get into anything permanent
// or into an AI context, not even through a query that has given its result another label.

const demo = loadTenant('org_hive_demo');
const goal = demo.text('program_stage', 'key', 2);
const { orgId, programId, connectionId } = demo;
/** Made up at run time, so that finding it anywhere proves that it came from the restricted rows. */
const CANARY = `CANARY_LI_9F3A2B_${randomBytes(4).toString('hex')}`;
const CANARY_VALUE = 7_919_333;
const live = new AbortController().signal;
let h: WorkerHarness;

beforeAll(async () => {
  h = await createWorkerHarness(inject('templateDatabase'), [demo]);
  await h.setManifest(demo, ALL_CAPABILITIES);
});
afterAll(() => h.close());
afterEach(async () => {
  vi.restoreAllMocks();
  await h.sql(orgId, 'update program set active_attribution_run_id = null, sealed_at = null, decision_blindness_enabled = true');
  for (const table of [
    'rollup_sealed', 'attribution_run', 'metric_snapshot', 'external_object', 'insight', 'rollup_daily', 'cost_entry', 'event', 'event_dedupe', 'touch', 'conversion', 'subject',
  ]) await h.sql(orgId, `delete from ${table}`);
});

const add = (table: string, row: Record<string, unknown>) => insertRow(h, orgId, table, { org_id: orgId, id: uuidv7(), ...row });
const seal = () => sealProgramCycle(h.deps, { org_id: orgId, program_id: programId }, live);
const sealed = () => h.sql<{ checksum_sha256: string; provenance: string; payload_json: SealedRollupPayload }>(orgId, 'select * from rollup_sealed');
const cost = (over: Record<string, unknown> = {}) => add('cost_entry', {
  program_id: programId, scope_kind: 'source_bucket', source_bucket_id: demo.bucketId, drop_key: 'a', period_start: '2026-09-01', period_end: '2026-09-30', entry_kind: 'preset',
  allocation_mode: 'additive', cash_cents: 1000, labor_minutes: 0, currency: 'USD', provenance: 'client_supplied', ...over,
});
/** Enough people for the small-group rule of V3 §6. */
async function arrangeConversions(people: number): Promise<void> {
  const events = Array.from({ length: people }, (_, i) => [bind(i + 1, mintRef(h.env, demo)), stage(i + 1, goal)]).flat();
  expect(new Set(await h.reasons(demo, events))).toEqual(new Set(['ok']));
}
async function arrangeRestricted(): Promise<void> {
  const object = await add('external_object', { connection_id: connectionId, object_type: 'post', external_id: CANARY, metadata_json: JSON.stringify({ title: CANARY }), provenance: 'linkedin_api' });
  await add('metric_snapshot', {
    connection_id: connectionId, external_object_id: object.id, metric_key: CANARY, metric_value: CANARY_VALUE, window_start: new Date(), window_end: new Date(), observed_at: new Date(),
    provisional: false, provenance: 'linkedin_api',
  });
  await add('insight', { program_id: programId, kind: 'summary', body_json: JSON.stringify({ text: CANARY }), provenance: 'linkedin_api' });
  await add('rollup_daily', { program_id: programId, day: '2026-10-01', source_bucket_id: demo.bucketId, click_origin: 'edge_redirect', edge_clicks: CANARY_VALUE, provenance: 'linkedin_api' });
}

/** What a careless report would do: join everything, add it up and call the result its own. */
const restamped = (provenance: Provenance) =>
  h.worker.transaction().execute(async (trx) => {
    const { sql } = await import('kysely');
    await sql`select set_config('app.org_id', ${orgId}, true)`.execute(trx);
    const { rows } = await sql<{ metric_key: string; value: number; provenance: Provenance; lineage: Provenance[] }>`
      select coalesce(max(m.metric_key), 'clicks') as metric_key, sum(r.edge_clicks + coalesce(m.metric_value, 0))::float8 as value, ${provenance}::text as provenance,
        array_agg(distinct r.provenance) || array_agg(distinct m.provenance) as lineage
      from rollup_daily r cross join metric_snapshot m where r.org_id = ${orgId}
    `.execute(trx);
    return rows;
  });

describe('the firewall in front of a dynamic join', () => {
  it('blocks the canary for AI and MCP, for exports and for seals, also with a new label', async () => {
    await arrangeRestricted();
    const { firewall } = h.deps;
    const rows = await restamped('first_party');
    expect(JSON.stringify(rows)).toContain(CANARY); // without the check it would get through
    expect(rows[0]?.provenance).toBe('first_party');

    const own = { metric_key: 'clicks', value: 3, provenance: 'edge_measured' as const, lineage: ['edge_measured'] };
    const allowed = firewall.filterAiMcpRows([...rows, own as never, { ...own, body: { sources: 'edge_measured,linkedin_api' } } as never]);
    expect(allowed).toEqual([own]);

    expect(() => firewall.assertNoLinkedinTaint(rows.flatMap((row) => row.lineage))).toThrow(expect.objectContaining({ code: 'linkedin_taint' }));
    const inputs = rows.map(({ metric_key, value, provenance, lineage }) => ({ program_id: programId, metric_key, dimensions: {}, value, provenance, lineage }) as SealedInput);
    expect(() => firewall.buildSealedRollup(inputs)).toThrow(expect.objectContaining({ code: 'linkedin_taint' }));
  });

  it('finds that SQL alone accepts the relabelled value, and only refuses the honest label', async () => {
    const row = { program_id: programId, sealed_at: new Date(), checksum_sha256: 'a'.repeat(64), payload_json: JSON.stringify({ value: CANARY }) };
    await expect(add('rollup_sealed', { ...row, provenance: 'linkedin_api' })).rejects.toMatchObject({ code: '23514' });
    await expect(add('rollup_sealed', { ...row, provenance: 'first_party' })).resolves.toBeTruthy();
  });
});

describe('cycle.seal', () => {
  it('seals a program that has restricted data beside its own, without a trace of it', async () => {
    await arrangeConversions(12);
    await arrangeRestricted();
    await add('rollup_daily', { program_id: programId, day: '2026-10-02', source_bucket_id: demo.bucketId, click_origin: 'edge_redirect', edge_clicks: 40, provenance: 'edge_measured' });
    await cost();
    await cost({ scope_kind: 'shared_overhead', source_bucket_id: null, provenance: 'linkedin_api', cash_cents: CANARY_VALUE });
    await seal();

    const [row] = await sealed();
    const text = JSON.stringify(await sealed());
    expect(text).not.toContain(CANARY);
    expect(text).not.toContain(String(CANARY_VALUE));
    expect(text).not.toContain('linkedin_api');
    expect(row?.checksum_sha256).toBe(row?.payload_json.checksum_sha256);
    expect(sealedRollupChecksum(row!.payload_json)).toBe(row?.checksum_sha256); // recomputed from what is stored
    const find = (metric: string, dimensions: Record<string, unknown>) =>
      row?.payload_json.rows.filter((item) => item.metric_key === metric && Object.entries(dimensions).every(([name, value]) => item.dimensions[name] === value)).map((item) => item.value);
    const bucket = demo.rows('source_bucket').find((item) => item.id === demo.bucketId)?.key;
    expect(find('conversions', { stage: goal, view: 'first_touch', source: bucket })).toEqual([12]);
    expect(find('conversions', { stage: goal, view: 'linear', source: 'total' })).toEqual([12]);
    expect(find('edge_clicks', { source: bucket })).toEqual([40]);
    expect(find('cash_cents', { scope: 'source_bucket', source: bucket })).toEqual([1000]);
    // Both sums contain the restricted entry, so they are left out rather than sealed too low.
    expect(find('cash_cents', { scope: 'program_total' })).toEqual([]);
    expect(find('cash_cents', { scope: 'shared_overhead' })).toEqual([]);

    const [program] = await h.sql(orgId, 'select sealed_at from program where id = $1', [programId]);
    expect(program?.sealed_at).toBeInstanceOf(Date);
    const audits = await h.sql(orgId, `select * from audit_log where action = 'cycle.sealed' order by created_at desc limit 1`);
    expect(audits).toMatchObject([{ actor_type: 'system', target_type: 'program', target_id: programId, metadata_json: { checksum_sha256: row?.checksum_sha256, omitted_cost_figures: 2 } }]);
  });

  it('refuses when the conversions themselves come from restricted data', async () => {
    await arrangeConversions(12);
    await add('event', { program_id: programId, occurred_at: '2026-10-01T12:00:00Z', event_id: CANARY, event_type: 'arrival', schema_version: 1, payload_json: '{}', provenance: 'linkedin_api' });
    await expect(seal()).rejects.toMatchObject({ code: 'linkedin_taint' });
    expect(await sealed()).toEqual([]);
    expect(await h.sql(orgId, 'select 1 from program where sealed_at is not null')).toEqual([]);
  });

  it('counts a preset that was replaced once, and seals an uncosted bucket as null', async () => {
    await arrangeConversions(1);
    await cost();
    await cost({ entry_kind: 'actual', replaces_preset: true, period_start: '2026-09-10', period_end: '2026-09-10', cash_cents: 700 });
    await seal();
    const [row] = await sealed();
    const costs = row!.payload_json.rows.filter((item) => item.metric_key === 'loaded_cents');
    const total = await h.sql(orgId, `select sum(loaded_cents)::int as naive from cost_entry where status = 'active'`);
    expect(total).toEqual([{ naive: 1700 }]);
    expect(costs.find((item) => item.dimensions.scope === 'program_total')?.value).toBe(700);
    const uncosted = costs.filter((item) => item.dimensions.status === 'uncosted');
    expect(uncosted.length).toBeGreaterThan(0);
    for (const item of uncosted) expect(item.value).toBeNull();
  });

  it('hides small groups for good, and leaves the stages of a blind review out', async () => {
    await arrangeConversions(3);
    await h.sql(orgId, 'update program_stage set is_decision_blind = true where program_id = $1 and key = $2', [programId, goal]);
    await seal();
    expect(JSON.stringify((await sealed())[0]?.payload_json)).not.toContain(`"${goal}"`);
    await h.sql(orgId, 'delete from rollup_sealed');
    await h.sql(orgId, 'update program set sealed_at = null');
    await h.sql(orgId, 'update program_stage set is_decision_blind = false where program_id = $1 and key = $2', [programId, goal]);
    await seal();
    const rows = (await sealed())[0]!.payload_json.rows.filter((item) => item.metric_key === 'conversions' && item.dimensions.stage === goal);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.value).toBeNull();
  });

  it('seals once, and stops later attribution runs', async () => {
    await arrangeConversions(1);
    await seal();
    await seal();
    expect(await sealed()).toHaveLength(1);
    const runs = await h.sql(orgId, 'select id from attribution_run');
    const { rerunAttribution } = await import('./tasks/attribution-rerun');
    await rerunAttribution(h.deps, { org_id: orgId, program_id: programId }, live);
    expect(await h.sql(orgId, 'select id from attribution_run')).toEqual(runs);
  });
});
