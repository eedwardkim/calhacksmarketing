import { withTenantTx } from '@waggle/db';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, type Harness, idOf, TENANTS } from '../../app/api/programs/_shared/testing';
import { loadIncompletePage } from './load';

const ORG = TENANTS.hive.org_id;
const PROGRAM = '01940000-0000-7000-8002-000000000001';
const CONNECTION = '01940000-0000-7000-8005-000000000001';
const BOUND = { INCOMPLETE_ALLOWED_ORG_ID: ORG, INCOMPLETE_ALLOWED_CONNECTION_ID: CONNECTION };
const stageId = (key: string) => idOf('hive', 'program_stage', { key });
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
  await h.sql(ORG, `update connection set status = 'active' where id = $1`, [CONNECTION]);
});
afterAll(() => h.close());

async function addAccount({ optedOut = false, deleted = false, programId = PROGRAM }: { optedOut?: boolean; deleted?: boolean; programId?: string } = {}) {
  const id = uuidv7();
  await h.sql(
    ORG,
    `insert into subject (org_id, id, identity_namespace, external_subject_id, hmac_key_version, first_seen_program_id, opted_out_at, deleted_at)
     values ($1, $2, 'origin', $3, 1, $4, $5, $6)`,
    [ORG, id, `v1_${id.replaceAll('-', '').repeat(2)}`, programId, optedOut ? new Date() : null, deleted ? new Date() : null],
  );
  return id;
}
const enter = (subject: string, stage: string, { state = 'active', lastActive = null, enteredAt = hoursAgo(200) }: { state?: string; lastActive?: Date | null; enteredAt?: Date } = {}) =>
  h.sql(
    ORG,
    `insert into conversion (org_id, id, program_id, subject_id, stage_id, entered_at, current_state, last_active_at) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [ORG, uuidv7(), PROGRAM, subject, stageId(stage), enteredAt, state, lastActive],
  );
const remind = (subject: string, arm: 'sent' | 'holdout', at: Date) =>
  h.sql(
    ORG,
    `insert into event (org_id, occurred_at, id, event_id, event_type, schema_version, program_id, subject_id, payload_json, provenance)
     values ($1, $2, $3, $4, 'reminder.assigned', 1, $5, $6, $7, 'first_party')`,
    [ORG, at, uuidv7(), uuidv7(), PROGRAM, subject, JSON.stringify({ campaign_key: 'week-3', run_id: uuidv7(), arm, template_key: null })],
  );

async function load(roles: { role: string; canExport?: boolean }[] = [{ role: 'owner' }], env: Parameters<typeof loadIncompletePage>[1] = BOUND) {
  const userId = uuidv7();
  await h.sql(ORG, `insert into auth."user" (id, name, email, "emailVerified") values ($1, 'Synthetic User', $2, true)`, [userId, `${userId}@example.invalid`]);
  // One role comes with the membership, further ones are granted on the program.
  for (const [index, { role, canExport = false }] of roles.entries()) {
    const values = [ORG, userId, role, canExport];
    if (index === 0) await h.sql(ORG, 'insert into membership (org_id, user_id, role, can_export_contacts) values ($1, $2, $3, $4)', values);
    else await h.sql(ORG, 'insert into program_role_grant (org_id, user_id, role, can_export_contacts, program_id) values ($1, $2, $3, $4, $5)', [...values, PROGRAM]);
  }
  const manifests = [{ supports_incomplete_pii_lookup: true }];
  return withTenantTx(h.db, ORG, (trx) => loadIncompletePage(trx, env, { orgId: ORG, userId, programId: PROGRAM, manifests, now: new Date() }));
}
const countsOf = async () => Object.fromEntries((await load()).strip.levels.map(({ level, count }) => [level, count]));
/** How the levels change when one more account is there. */
async function levelOf(arrange: () => Promise<unknown>): Promise<string[]> {
  const before = await countsOf();
  await arrange();
  const after = await countsOf();
  return Object.keys(after).filter((level) => after[level] === (before[level] ?? 0) + 1);
}

describe('reconciliation strip', () => {
  it.each<[string, string[], () => Promise<unknown>]>([
    ['reached the primary goal', ['terminal_completed'], async () => enter(await addAccount({ optedOut: true }), 'submitted')],
    ['withdrew the goal while the earlier stage stays active', ['withdrawn_declined_reversed'], async () => {
      const id = await addAccount();
      await enter(id, 'started', { lastActive: hoursAgo(1) });
      await enter(id, 'submitted', { state: 'withdrawn' });
    }],
    ['opted out', ['opted_out'], async () => enter(await addAccount({ optedOut: true }), 'started', { lastActive: hoursAgo(1) })],
    ['was held out last time', ['holdout'], async () => {
      const id = await addAccount();
      await remind(id, 'sent', hoursAgo(300));
      await remind(id, 'holdout', hoursAgo(200));
    }],
    ['got a reminder within the cooldown', ['cooldown_excluded'], async () => remind(await addAccount(), 'sent', hoursAgo(71))],
    ['got the maximum number of reminders', ['cooldown_excluded'], async () => {
      const id = await addAccount();
      for (const hours of [600, 500, 400]) await remind(id, 'sent', hoursAgo(hours));
    }],
    ['got a reminder after the cooldown and is active', ['active'], async () => {
      const id = await addAccount();
      await remind(id, 'sent', hoursAgo(73));
      await enter(id, 'started', { lastActive: hoursAgo(47) });
    }],
    ['is idle for more than 48 hours', ['stalled'], async () => enter(await addAccount(), 'started', { lastActive: hoursAgo(49) })],
    ['started without reporting a section yet', ['active'], async () => enter(await addAccount(), 'started', { enteredAt: hoursAgo(3) })],
    ['only has an account', ['account_only'], async () => enter(await addAccount(), 'account_created', { enteredAt: hoursAgo(3) })],
    ['is deleted', [], async () => enter(await addAccount({ deleted: true }), 'started', { lastActive: hoursAgo(1) })],
    ['belongs to another program', [], async () => addAccount({ programId: '01940000-0000-7000-8002-000000000002' })],
  ])('counts an account that %s', async (_name, expected, arrange) => expect(await levelOf(arrange)).toEqual(expected));

  it('does not give a hidden decision away', async () => {
    await h.sql(ORG, 'update program_stage set is_decision_blind = true where id = $1', [stageId('checked_in')]);
    try {
      expect(
        await levelOf(async () => {
          const id = await addAccount();
          await enter(id, 'started', { lastActive: hoursAgo(1) });
          await enter(id, 'checked_in', { state: 'declined' });
        }),
      ).toEqual(['active']);
    } finally {
      await h.sql(ORG, 'update program_stage set is_decision_blind = false where id = $1', [stageId('checked_in')]);
    }
  });

  it('adds up to all accounts and to 100%', async () => {
    const { strip } = await load();
    expect(strip.levels.reduce((sum, { count }) => sum + count, 0)).toBe(strip.total_accounts);
    expect(strip.levels.reduce((sum, { pct }) => sum + pct, 0)).toBeCloseTo(100);
  });
});

describe('gate', () => {
  it('needs an outreach role, whatever else somebody holds', async () => {
    expect((await load([{ role: 'owner' }, { role: 'marketer' }])).gate).toMatchObject({ kind: 'aggregate_only', reason: expect.stringContaining('outreach role') });
    const { gate, stages, buckets } = await load([{ role: 'outreach', canExport: true }]);
    expect(gate).toEqual({ kind: 'people', canExport: true, canRemind: true });
    expect(stages.map(({ key, sections }) => [key, sections.length])).toEqual([['account_created', 0], ['started', 4]]);
    expect(buckets.length).toBeGreaterThan(0);
  });
  it('offers the export only with its own permission', async () => {
    expect((await load([{ role: 'outreach' }])).gate).toMatchObject({ kind: 'people', canExport: false });
  });
  it('refuses outreach together with reviewer', async () => {
    expect((await load([{ role: 'outreach' }, { role: 'reviewer' }])).gate).toMatchObject({ kind: 'aggregate_only', reason: expect.stringContaining('both') });
  });
  it('needs an origin that the operator has bound to this program', async () => {
    const reason = 'Live participant lookup is not bound to an approved origin connection for this program.';
    const unbound = { INCOMPLETE_ALLOWED_ORG_ID: undefined, INCOMPLETE_ALLOWED_CONNECTION_ID: undefined };
    const other = { ...BOUND, INCOMPLETE_ALLOWED_CONNECTION_ID: '01940000-0000-7000-8005-0000000000ff' };
    for (const env of [unbound, other]) expect((await load([{ role: 'outreach' }], env)).gate).toEqual({ kind: 'aggregate_only', reason });
  });
  it('is closed for everyone during the review window', async () => {
    await h.sql(ORG, `delete from membership where role in ('reviewer', 'outreach')`);
    await h.sql(ORG, 'update program set review_window_active = true where id = $1', [PROGRAM]);
    for (const role of ['owner', 'outreach']) expect((await load([{ role }])).gate).toMatchObject({ kind: 'aggregate_only', reason: expect.stringContaining('review window is open') });
  });
});
