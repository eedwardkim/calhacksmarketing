import { withTenantTx } from '@waggle/db';
import { v7 as newId } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadTable } from '../../../components/links/load';
import { otherTenant } from '../links/testing';
import { createHarness, type Harness } from '../programs/_shared/testing';
import { loadProgramContext, loadRunStatus } from './_lib/program';
import { AT, createProgram, type TestProgram } from './testing';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const HOUR_MS = 3_600_000;
const statusOf = ({ orgId, id }: TestProgram) =>
  withTenantTx(harness.db, orgId, async (trx) => loadRunStatus(trx, await loadProgramContext(trx, orgId, id, undefined)));
const isStale = async (program: TestProgram) => (await statusOf(program))?.isStale;
const lastTouches = async (program: TestProgram) => (await program.links()).rows.find(({ row_kind }) => row_kind === 'total')?.last_touch_conversions;

/** A touch, stored now, of somebody in the program who has converted. */
const touchLate = (program: TestProgram, hoursBefore: number) =>
  harness.sql(
    program.orgId,
    `insert into touch (org_id, id, program_id, subject_id, touch_type, touch_class, click_origin, carried_by, ref_integrity, registry_status, is_nurture, arrived_at, bound_at)
     select $1, $2, $3, subject_id, 'utm_only', 'click', 'none', 'url', 'utm_only', 'unverified', false, $4, $4 from conversion where program_id = $3 limit 1`,
    [program.orgId, newId(), program.id, new Date(Date.parse(AT) - hoursBefore * HOUR_MS).toISOString()],
  );

describe.each(['hive', 'nonHive'] as const)('attribution run of %s', (tenant) => {
  it('says that its credit is out of date once more people have converted, until the next run', async () => {
    const program = await createProgram(harness, { tenant });
    const link = await program.link('alpha');
    const touches = [{ link: link.id, hours: 1 }];
    await program.convert({ count: 10, touches });
    expect(await statusOf(program)).toBeNull();

    await program.attribute();
    expect(await isStale(program)).toBe(false);
    await program.convert({ count: 90, touches });
    expect([await lastTouches(program), await isStale(program)]).toEqual([10, true]);

    await program.attribute();
    expect([await lastTouches(program), await isStale(program)]).toEqual([100, false]);
  });

  it('is not affected by the other programs', async () => {
    const [mine, sibling, theirs] = [
      await createProgram(harness, { tenant }), await createProgram(harness, { tenant }), await createProgram(harness, { tenant: otherTenant(tenant) }),
    ];
    for (const program of [mine, sibling, theirs]) await program.convert({ count: 1 });
    for (const program of [mine, sibling, theirs]) await program.attribute();
    await sibling.convert({ count: 1 });
    await theirs.convert({ count: 1 });
    expect([await isStale(mine), await isStale(sibling), await isStale(theirs)]).toEqual([false, true, true]);
  });
});

describe('what makes a run out of date', () => {
  async function attributed(): Promise<TestProgram> {
    const program = await createProgram(harness);
    await program.convert({ count: 3 });
    await program.attribute();
    expect(await isStale(program)).toBe(false);
    return program;
  }

  it('is a conversion that was withdrawn, or that came back', async () => {
    const program = await attributed();
    const setState = (state: string) => harness.sql(program.orgId, 'update conversion set current_state = $2 where program_id = $1', [program.id, state]);
    await setState('withdrawn');
    expect(await isStale(program)).toBe(true);
    await program.attribute();
    expect(await isStale(program)).toBe(false);
    await setState('active');
    expect(await isStale(program)).toBe(true);
  });

  it.each([
    ['just inside the window', 30 * 24, true],
    ['before the window', 30 * 24 + 1, false],
    ['at the conversion', 0, true],
    ['after the conversion', -1, false],
  ])('is a late touch only where it can earn credit: %s', async (_, hoursBefore, expected) => {
    const program = await attributed();
    await touchLate(program, hoursBefore);
    expect(await isStale(program)).toBe(expected);
    await program.attribute();
    expect(await isStale(program)).toBe(false);
  });

  it('is measured with the window of the run', async () => {
    const program = await attributed();
    await program.attribute(60);
    await touchLate(program, 45 * 24);
    expect(await isStale(program)).toBe(true);
  });

  it('is neither a stage without credit nor one hidden from a blind review', async () => {
    const program = await attributed();
    await program.convert({ stage: 'signed_up', count: 1 });
    expect(await isStale(program)).toBe(false);
    await harness.sql(program.orgId, 'update program_stage set is_decision_blind = true where id = $1', [program.stage.attended]);
    await harness.sql(program.orgId, 'update program set decision_blindness_enabled = true where id = $1', [program.id]);
    await program.convert({ stage: 'attended', count: 1 });
    expect(await isStale(program)).toBe(false);
  });
});

describe('the Links page', () => {
  it('gets the status of its run, whatever goal the address names', async () => {
    const program = await createProgram(harness);
    const load = (goal?: string) => withTenantTx(harness.db, program.orgId, (trx) => loadTable(trx, program.orgId, program.id, goal));
    expect(await load()).toMatchObject({ run: null, table: { attribution_run_id: null } });
    const before = Date.now();
    const runId = await program.attribute(60);
    await program.convert({ count: 1 });
    for (const goal of [undefined, 'started', 'nothing']) {
      const { run, table } = await load(goal);
      expect(table).toMatchObject({ attribution_run_id: runId, window_days: 60 });
      expect(run?.isStale).toBe(true);
      expect(Math.abs(Date.parse(run?.asOf ?? '') - before)).toBeLessThan(60_000);
    }
  });
});
