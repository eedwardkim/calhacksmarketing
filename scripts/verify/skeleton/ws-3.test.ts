import { type EventEnvelope, EventEnvelopeSchema } from '@waggle/contracts/dtos';
import { parseWebEnv } from '@waggle/contracts/env';
import { createAppWebPool, createDb, type Database, withTenantTx } from '@waggle/db';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createTestSession } from '../../../packages/auth/src/testing/session';
import { idOf, readGolden, readGoldenText, rowsOf, tenants } from './lib/fixtures';
import { visibleHtml } from './lib/html';
import { recordStageEvent, type StageContext } from './lib/reference-ingest';
import { webEnvironment } from './lib/web-server';

interface StageCase { events: EventEnvelope[]; expected: { reason_codes: string[] } }
const TENANT_WORDS = /\bhive\b|cal ?hacks|hackathon|stalled|admissions|essays|resume/i;

let db: Kysely<Database>;
beforeAll(() => { db = createDb(createAppWebPool({ connectionString: inject('skeleton').appWebUrl, max: 2 })); });
afterAll(() => db?.destroy());

const contextOf = (tenant: (typeof tenants)[keyof typeof tenants]): StageContext => ({
  orgId: tenant.org_id, programId: idOf(tenant, 'program'), connectorId: idOf(tenant, 'connection'),
});
async function run(context: StageContext, events: EventEnvelope[]) {
  const codes = [];
  for (const event of events) codes.push(await recordStageEvent(db, context, EventEnvelopeSchema.parse(event)));
  return codes;
}
const conversions = (context: StageContext) => withTenantTx(db, context.orgId, (trx) =>
  trx.selectFrom('conversion as c').innerJoin('program_stage as s', 's.id', 'c.stage_id').innerJoin('subject as u', 'u.id', 'c.subject_id')
    .select(['s.key as stage_key', 'c.instance_key', 'c.current_state', 'c.entered_at', 'u.external_subject_id']).orderBy('c.entered_at').execute());

describe('WS-3: a tenant without progress tracking and with repeat conversions', () => {
  const context = contextOf(tenants.nonHive);

  it('GF-15: counts every purchase of one subject, and only with an instance_key', async () => {
    const gf = readGolden<StageCase & { expected: { conversions: number; subjects: number } }>('gf-15');
    expect(await run(context, gf.events)).toEqual(gf.expected.reason_codes);
    const rows = await conversions(context);
    expect(rows.map((row) => row.instance_key)).toEqual(['order-1', 'order-2']);
    expect(new Set(rows.map((row) => row.external_subject_id)).size).toBe(gf.expected.subjects);
    expect(rows).toHaveLength(gf.expected.conversions);
  });

  it('GF-22: keeps utm-only touches unregistered and leaves subjects without a touch unattributed', async () => {
    const gf = readGolden<StageCase & { events: EventEnvelope[] }>('gf-22');
    expect(await run(context, gf.events)).toEqual(['ok', 'ok', 'ok']);
    const goal = await withTenantTx(db, context.orgId, (trx) => trx.selectFrom('program_stage').select(['key', 'is_repeatable']).where('is_primary_goal', '=', true).where('program_id', '=', context.programId).execute());
    expect(goal).toEqual([{ key: 'purchased', is_repeatable: true }]);
    const touches = await withTenantTx(db, context.orgId, (trx) =>
      trx.selectFrom('conversion as c').leftJoin('touch as t', 't.subject_id', 'c.subject_id').leftJoin('placement_ref as p', 'p.id', 't.placement_ref_id').leftJoin('source_bucket as b', 'b.id', 'p.source_bucket_id')
        .select(['c.instance_key', 't.touch_type', 't.ref_integrity', 'b.key as bucket']).where('c.instance_key', 'in', ['order-10', 'order-11', 'order-12']).orderBy('c.instance_key').execute());
    expect(touches).toEqual([
      { instance_key: 'order-10', touch_type: 'utm_only', ref_integrity: 'utm_only', bucket: null },
      { instance_key: 'order-11', touch_type: null, ref_integrity: null, bucket: null },
      { instance_key: 'order-12', touch_type: 'click', ref_integrity: 'registry_bare', bucket: 'partner_links' },
    ]);
  });

  it('hides /incomplete and contains no other tenant vocabulary', async () => {
    const page = async (tenant: (typeof tenants)[keyof typeof tenants]) => {
      const member = rowsOf(tenant, 'membership')[0]?.user_id as string;
      const cookie = await createTestSession({ db, env: parseWebEnv(webEnvironment({ DATABASE_URL: inject('skeleton').appWebUrl })) }, member);
      const response = await fetch(`${inject('skeleton').webUrl}/programs/${idOf(tenant, 'program')}/links`, { headers: { cookie } });
      expect(response.status).toBe(200);
      return visibleHtml(await response.text());
    };
    const html = await page(tenants.nonHive);
    expect(html).toContain('Summit 2027');
    expect(html).not.toMatch(/incomplete/i);
    expect(html).not.toMatch(TENANT_WORDS);
    expect(readGoldenText('org_non_hive').replaceAll('org_non_hive', '')).not.toMatch(TENANT_WORDS);
    // The capability turns it on, not the connector's name.
    expect(await page(tenants.hive)).toMatch(/href="\/programs\/[^"]+\/incomplete"/);
  });
});

describe('GF-14: reversible, non-repeatable stages', () => {
  it('follows the state machine; withdrawal is a state and not a stage', async () => {
    const context = contextOf(tenants.hive);
    const gf = readGolden<StageCase & { expected: { conversions: { stage_key: string; current_state: string; entered_at: string }[] } }>('gf-14');
    expect(await run(context, gf.events)).toEqual(gf.expected.reason_codes);
    const rows = await conversions(context);
    expect(rows.map(({ stage_key, current_state, entered_at }) => ({ stage_key, current_state, entered_at: entered_at.toISOString().replace('.000', '') }))).toEqual(gf.expected.conversions);
    const stages = await withTenantTx(db, context.orgId, (trx) => trx.selectFrom('program_stage').select('key').execute());
    expect(stages.map((stage) => stage.key)).not.toContain('withdrawn');
  });
});
