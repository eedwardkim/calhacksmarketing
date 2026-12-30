import { withTenantTx } from '@waggle/db';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { otherTenant } from '../../../../api/links/testing';
import { createHarness, type Harness, TENANTS } from '../../../../api/programs/_shared/testing';
import { createProgram, type TestProgram } from '../../../../api/views/testing';
import { loadOverviewPage } from './load';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());
// Contacts and partners belong to the organization, so all programs of the file share them.
afterEach(async () => {
  for (const { org_id } of Object.values(TENANTS)) {
    await harness.sql(org_id, 'delete from contact_lead');
    await harness.sql(org_id, 'delete from partner');
  }
});

const load = ({ orgId, id }: Pick<TestProgram, 'orgId' | 'id'>, goal?: string) =>
  withTenantTx(harness.db, orgId, (trx) => loadOverviewPage(trx, orgId, id, goal));
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const addLeads = async (program: TestProgram, count: number, columns: Record<string, unknown> = {}) => {
  for (let i = 0; i < count; i += 1) {
    await program.insert('contact_lead', {
      id: uuidv7(), email_enc: Buffer.from('synthetic'), name_enc: Buffer.from('synthetic'), consent_at: daysAgo(90), consent_channel: 'form', ...columns,
    });
  }
};
const setMode = (program: TestProgram, privacy: string, cookies: string) =>
  harness.sql(program.orgId, 'update program set privacy_mode = $2, cookie_mode = $3 where id = $1', [program.id, privacy, cookies]);

describe('goal', () => {
  it('offers the funnel stages and starts with the primary one', async () => {
    const data = await load(await createProgram(harness));
    expect(data).toMatchObject({ unknownGoal: false, run: null, overview: { goal_stage_key: 'ordered' } });
    expect(data.goals).toEqual([{ value: 'started', label: 'Started' }, { value: 'ordered', label: 'Ordered' }, { value: 'attended', label: 'Attended' }]);
  });

  it('follows the address, and falls back when it names nothing the program has', async () => {
    const program = await createProgram(harness);
    expect(await load(program, 'started')).toMatchObject({ unknownGoal: false, overview: { goal_stage_key: 'started' } });
    expect(await load(program, 'nothing')).toMatchObject({ unknownGoal: true, overview: { goal_stage_key: 'ordered' } });
    expect(await load(program, 'signed_up')).toMatchObject({ unknownGoal: true, overview: { goal_stage_key: 'ordered' } }); // never receives credit
    expect(await load(program, '')).toMatchObject({ unknownGoal: false, overview: { goal_stage_key: 'ordered' } });
  });

  it('answers for a stage hidden by decision blindness like for one that does not exist', async () => {
    const program = await createProgram(harness);
    await program.convert({ stage: 'attended', count: 25 });
    await harness.sql(program.orgId, 'update program_stage set is_decision_blind = true where id = $1', [program.stage.attended]);
    await harness.sql(program.orgId, 'update program set decision_blindness_enabled = true where id = $1', [program.id]);
    const data = await load(program, 'attended');
    expect(data).toMatchObject({ unknownGoal: true, overview: { goal_stage_key: 'ordered' } });
    expect(JSON.stringify(data)).not.toMatch(/attended/i);
  });

  it('knows whether the credit still belongs to the counts next to it', async () => {
    const program = await createProgram(harness);
    await program.convert({ count: 10 });
    await program.attribute();
    expect((await load(program)).run).toEqual({ asOf: expect.any(String), isStale: false });

    await program.convert({ count: 90 });
    const { run, overview } = await load(program);
    expect(overview.headline).toBe('Ordered: 100 so far.');
    expect(overview.attribution.find(({ credit_kind }) => credit_kind === 'unattributed')?.last_touch_credit_micros).toBe(10_000_000);
    expect(run?.isStale).toBe(true);
  });
});

describe('contacts', () => {
  it('has none for an organization without any', async () => {
    expect(await load(await createProgram(harness))).toMatchObject({ contacts: null, partners: null });
  });

  it('counts the warmth ladder without small groups or anything that names a person', async () => {
    const program = await createProgram(harness);
    await setMode(program, 'M2', 'on');
    await addLeads(program, 12, { last_click_at: daysAgo(3) });
    await addLeads(program, 11, { last_click_at: daysAgo(30) });
    await addLeads(program, 10);
    await addLeads(program, 4, { last_click_at: daysAgo(3), unsubscribed_at: daysAgo(1) });
    await addLeads(program, 5, { last_click_at: daysAgo(3), delete_by: daysAgo(1) }); // waits for the purge
    const { contacts } = await load(program);
    expect(contacts?.trackingEnabled).toBe(true);
    expect(contacts?.tiers.rows.map(({ label, sample_n }) => [label, sample_n])).toEqual([
      ['unsubscribed_suppressed', null], ['warm', 12], ['cool_dormant', 11], ['cold', null], ['unobservable', null], // cold hides unsubscribed
    ]);
    expect(contacts?.tiers.total?.sample_n).toBe(37);
    expect(JSON.stringify(contacts)).not.toMatch(/_enc|synthetic|consent/);
  });

  it.each([['M1', 'off'], ['M0', 'off']])('cannot observe clicks in mode %s with cookies %s', async (privacy, cookies) => {
    const program = await createProgram(harness);
    await setMode(program, privacy, cookies);
    await addLeads(program, 12, { last_click_at: daysAgo(3) });
    const { contacts } = await load(program);
    expect(contacts?.trackingEnabled).toBe(false);
    expect(contacts?.tiers.rows.filter(({ sample_n }) => sample_n !== null).map(({ label }) => label)).toEqual(['unobservable']);
  });
});

describe.each(['hive', 'nonHive'] as const)('isolation of %s', (tenant) => {
  it('shows the audiences of its own organization only', async () => {
    const [mine, theirs] = [await createProgram(harness, { tenant }), await createProgram(harness, { tenant: otherTenant(tenant) })];
    await addLeads(theirs, 12);
    await theirs.insert('partner', { id: uuidv7(), name: 'Synthetic partner' });
    expect(await load(mine)).toMatchObject({ contacts: null, partners: null });
    const other = await load(theirs);
    expect(other.contacts?.tiers.total?.sample_n).toBe(12);
    expect(other.partners).toBe(1);
  });

  it('does not find a program of somebody else', async () => {
    const theirs = await createProgram(harness, { tenant: otherTenant(tenant) });
    await expect(load({ orgId: TENANTS[tenant].org_id, id: theirs.id })).rejects.toMatchObject({ status: 404 });
  });
});
