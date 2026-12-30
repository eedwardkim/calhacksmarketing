import type { Provenance } from '@waggle/contracts/enums';
import type { ProvenanceFirewallPort } from '@waggle/contracts/ports';
import { type TenantTx, withTenantTx } from '@waggle/db';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CreativeTagsData } from '../../../../../components/learnings/creative-tags';
import type { RetentionData } from '../../../../../components/learnings/retention';
import { otherTenant } from '../../../../api/links/testing';
import { createHarness, type Harness, TENANTS } from '../../../../api/programs/_shared/testing';
import { createProgram, type TestProgram } from '../../../../api/views/testing';
import { loadCreativeTags } from './creative-tags';
import { loadCycleSeal } from './cycle-seal';
import { loadRetention } from './retention';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const as = <T>(orgId: string, read: (trx: TenantTx) => Promise<T>) => withTenantTx(harness.db, orgId, read);
const foreignOrg = (program: TestProgram) => TENANTS[otherTenant(program.tenant)].org_id;
const hideStage = async (program: TestProgram, stageId: string) => {
  await harness.sql(program.orgId, 'update program_stage set is_decision_blind = true where id = $1', [stageId]);
  await harness.sql(program.orgId, 'update program set decision_blindness_enabled = true where id = $1', [program.id]);
};

describe('retention and referrals', () => {
  const retention = (program: TestProgram) => as(program.orgId, (trx) => loadRetention(trx, program.orgId, program.id));
  const addMembers = async (program: TestProgram, count: number, columns: Record<string, unknown>) => {
    for (let i = 0; i < count; i += 1) {
      const id = uuidv7();
      await program.insert('series_cohort_membership', {
        id, series_key: 'synthetic-series', cohort_key: `member-${id}`, program_id: program.id, is_returning: false, ledger_hash: `el_v1_${id}`, ...columns,
      });
    }
  };
  const table = (data: RetentionData | null) =>
    data &&
    Object.fromEntries(
      [...data.rows, data.total].map(({ key, cells }) => [key, Object.fromEntries(cells.map(({ count }, i) => [data.columns[i]?.key, count]))]),
    );

  it('has nothing to show before any row was computed, and adds none', async () => {
    const program = await createProgram(harness);
    expect(await retention(program)).toBeNull();
    expect(await harness.sql(program.orgId, 'select 1 from series_cohort_membership where program_id = $1', [program.id])).toEqual([]);
  });

  it('counts first-time and returning people, referrals and reached stages', async () => {
    const program = await createProgram(harness);
    await addMembers(program, 20, { stage_outcomes_json: { started: true, ordered: true } });
    await addMembers(program, 12, { stage_outcomes_json: { started: true, ordered: false }, referrer_cohort_key: 'member-x' });
    await addMembers(program, 15, { is_returning: true, stage_outcomes_json: { ordered: true, signed_up: true, unknown: true } });
    const data = await retention(program);
    expect(data?.columns.map(({ label }) => label)).toEqual(['People', 'Referred', 'Started', 'Ordered', 'Attended']);
    expect(table(data)).toEqual({
      first_time: { people: 32, referred: 12, 'stage:started': 32, 'stage:ordered': 20, 'stage:attended': null },
      returning: { people: 15, referred: null, 'stage:started': null, 'stage:ordered': 15, 'stage:attended': null },
      total: { people: 47, referred: 12, 'stage:started': 32, 'stage:ordered': 35, 'stage:attended': null },
    });
    expect(JSON.stringify(data)).not.toMatch(/el_v1|member-|synthetic-series/);
  });

  it('hides small groups, and the large one that would give them away', async () => {
    const program = await createProgram(harness);
    await addMembers(program, 9, { is_returning: true });
    await addMembers(program, 30, {});
    expect(table(await retention(program))).toMatchObject({ first_time: { people: null }, returning: { people: null }, total: { people: 39 } });
  });

  it('leaves out stages hidden by decision blindness', async () => {
    const program = await createProgram(harness);
    await addMembers(program, 12, { stage_outcomes_json: { ordered: true, attended: true } });
    expect(table(await retention(program))?.first_time).toHaveProperty('stage:attended', 12);
    await hideStage(program, program.stage.attended);
    const data = await retention(program);
    expect(JSON.stringify(data)).not.toMatch(/attended/i);
    expect(table(data)?.first_time).toMatchObject({ 'stage:ordered': 12 });
  });

  it.each(['hive', 'nonHive'] as const)('keeps the rows of %s to itself', async (tenant) => {
    const program = await createProgram(harness, { tenant });
    await addMembers(program, 12, {});
    expect(await as(foreignOrg(program), (trx) => loadRetention(trx, program.orgId, program.id)).catch(({ status }) => status)).toBe(404);
    expect(await retention(await createProgram(harness, { tenant: otherTenant(tenant) }))).toBeNull();
  });
});

describe('creative tags', () => {
  const creative = (program: TestProgram, mode: 'M0' | 'M1' = 'M1') => as(program.orgId, (trx) => loadCreativeTags(trx, program.orgId, program.id, mode));
  const addTag = async (program: TestProgram, dimension: string, slug: string, status = 'active') => {
    const id = uuidv7();
    await program.insert('program_tag', { id, program_id: program.id, dimension, slug, label: slug, status });
    return id;
  };
  const row = (data: CreativeTagsData, label: string) => data.dimensions.flatMap(({ tags }) => tags).find((tag) => tag.label === label);

  it('counts child links only, with the clicks of each origin apart and the last touch', async () => {
    const program = await createProgram(harness);
    const [speed, video] = [await addTag(program, 'angle', 'speed'), await addTag(program, 'format', 'video')];
    const standard = await program.link('alpha', { is_universal_default: true });
    const [one, two] = [await program.link('alpha', { angle_tag_id: speed, format_tag_id: video }), await program.link('beta', { angle_tag_id: speed })];
    const clicks = (link: { id: string }, columns: Record<string, unknown>) =>
      program.clicks({ source_bucket_id: program.bucket.alpha, placement_ref_id: link.id, ...columns });
    await clicks(standard, { edge_clicks: 900 });
    await clicks(one, { edge_clicks: 100 });
    await clicks(two, { click_origin: 'origin_arrival', origin_arrivals: 40, provenance: 'origin_measured' });
    await program.convert({ count: 50, touches: [{ link: standard.id, hours: 1 }] });
    await program.convert({ count: 12, touches: [{ link: two.id, hours: 5 }, { link: one.id, hours: 1 }] });
    await program.convert({ count: 11, touches: [{ link: one.id, hours: 5 }, { link: two.id, hours: 1 }] });
    await program.convert({ stage: 'started', count: 30, touches: [{ link: one.id, hours: 1 }] }); // not the goal
    await program.attribute();

    const data = await creative(program);
    expect(data).toMatchObject({ goalLabel: 'Ordered', missing: null });
    expect(row(data, 'speed')).toEqual({
      tagId: speed, label: 'speed', deprecated: false, links: 2,
      clicks: { edge_clicks: 100, origin_arrivals: 40, click_origin_mode: 'mixed' }, conversions: { count: 23 },
    });
    expect(row(data, 'video')).toMatchObject({ links: 1, clicks: { edge_clicks: 100, click_origin_mode: 'edge' }, conversions: { count: 12 } });
    expect(row(data, 'No format tag')).toMatchObject({ links: 1, conversions: { count: 11 } });
    expect(row(data, 'No angle tag')).toBeUndefined();
  });

  it('hides nine people with thirty conversions', async () => {
    const program = await createProgram(harness);
    const link = await program.link('alpha', { angle_tag_id: await addTag(program, 'angle', 'speed') });
    await program.convert({ count: 9, instances: 4, touches: [{ link: link.id, hours: 1 }] });
    await program.attribute();
    expect(row(await creative(program), 'speed')?.conversions).toEqual({ count: null, withheld: 'small_sample' });
  });

  it('has no conversions before the first run, in mode M0, or for a goal that is hidden', async () => {
    const program = await createProgram(harness);
    const link = await program.link('alpha', { angle_tag_id: await addTag(program, 'angle', 'speed') });
    await program.convert({ count: 12, touches: [{ link: link.id, hours: 1 }] });
    const early = await creative(program);
    expect([early.missing, row(early, 'speed')?.conversions]).toEqual(['no_run', null]);
    await program.attribute();
    expect(row(await creative(program), 'speed')?.conversions).toEqual({ count: 12 });
    const locked = await creative(program, 'M0');
    expect([locked.missing, row(locked, 'speed')?.conversions]).toEqual(['locked', null]);
    await hideStage(program, program.stage.ordered);
    const blind = await creative(program);
    expect([blind.missing, blind.goalLabel, row(blind, 'speed')?.conversions]).toEqual(['no_goal', null, null]);
  });

  it('lists tags by name, deprecated ones included', async () => {
    const program = await createProgram(harness);
    for (const [slug, status] of [['c', 'active'], ['a', 'deprecated'], ['b', 'active']] as const) await addTag(program, 'angle', slug, status);
    expect((await creative(program)).dimensions).toMatchObject([
      { dimension: 'angle', tags: [{ label: 'a', deprecated: true, links: 0 }, { label: 'b', deprecated: false }, { label: 'c' }] },
      { dimension: 'format', tags: [] },
    ]);
  });

  it.each(['hive', 'nonHive'] as const)('keeps the tags of %s to itself', async (tenant) => {
    const program = await createProgram(harness, { tenant });
    await addTag(program, 'angle', 'speed');
    expect(await as(foreignOrg(program), (trx) => loadCreativeTags(trx, program.orgId, program.id, 'M1')).catch(({ status }) => status)).toBe(404);
    expect(row(await creative(await createProgram(harness, { tenant })), 'speed')).toBeUndefined();
  });
});

type Firewall = Pick<ProvenanceFirewallPort, 'filterAiMcpRows'>;

describe('cycle seal', () => {
  /** Stands in for the port of another lane: drops what it is told is tainted. */
  const firewallAgainst = (...tainted: Provenance[]): Firewall => ({
    filterAiMcpRows: (rows) => rows.filter(({ provenance }) => !tainted.includes(provenance)),
  });
  const failure = new Error('synthetic failure');
  const failing: Firewall = {
    filterAiMcpRows: () => {
      throw failure;
    },
  };
  const seal = (program: TestProgram, firewall: Firewall, orgId = program.orgId) => as(orgId, (trx) => loadCycleSeal(trx, program.orgId, program.id, firewall));
  const addSeal = (program: TestProgram, day: number, provenance: Provenance) => {
    const value = { program_id: program.id, metric_key: 'credit_micros', dimensions: { source_bucket: 'a' }, value: null, provenance };
    return program.insert('rollup_sealed', {
      id: uuidv7(), program_id: program.id, sealed_at: `2026-12-0${day}T09:00:00Z`, checksum_sha256: String(day).repeat(64), provenance,
      payload_json: { program_id: program.id, provenance, checksum_sha256: String(day).repeat(64), rows: [value] },
    });
  };

  it('is not sealed without rows, and does not ask the firewall about nothing', async () => {
    expect(await seal(await createProgram(harness), failing)).toEqual({ sealed: false, rollups: [] });
  });

  it('shows the latest seal first, with a summary of its payload', async () => {
    const program = await createProgram(harness);
    await addSeal(program, 1, 'first_party');
    await addSeal(program, 2, 'edge_measured');
    const { sealed, rollups } = await seal(program, firewallAgainst('linkedin_api', 'estimated'));
    expect(sealed).toBe(true);
    expect(rollups).toMatchObject([
      { sealed_at: '2026-12-02T09:00:00.000Z', checksum_sha256: '2'.repeat(64), provenance: 'edge_measured' },
      { sealed_at: '2026-12-01T09:00:00.000Z', metrics: [{ metric_key: 'credit_micros', dimensions: ['source_bucket'], values: 1, withheld: 1 }] },
    ]);
  });

  it('leaves out tainted rows, but does not call the cycle unsealed because of it', async () => {
    const program = await createProgram(harness);
    await addSeal(program, 1, 'first_party');
    await addSeal(program, 2, 'client_supplied');
    // The table refuses provider data and estimates, so this one plays their part.
    expect((await seal(program, firewallAgainst('client_supplied'))).rollups.map(({ provenance }) => provenance)).toEqual(['first_party']);
    expect(await seal(program, firewallAgainst('client_supplied', 'first_party'))).toEqual({ sealed: true, rollups: [] });
  });

  it('shows nothing when the firewall fails', async () => {
    const program = await createProgram(harness);
    await addSeal(program, 1, 'first_party');
    await expect(seal(program, failing)).rejects.toBe(failure);
  });

  it.each(['hive', 'nonHive'] as const)('keeps the seals of %s to itself', async (tenant) => {
    const program = await createProgram(harness, { tenant });
    await addSeal(program, 1, 'first_party');
    expect((await seal(program, firewallAgainst())).sealed).toBe(true);
    expect((await seal(program, firewallAgainst(), foreignOrg(program))).sealed).toBe(false);
    expect((await seal(await createProgram(harness, { tenant }), firewallAgainst())).sealed).toBe(false);
  });
});
