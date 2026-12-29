import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EACH_TENANT, overlapping, whileInsertsFail } from '../links/testing';
import { call, createHarness, type Harness, idOf, type TenantName, TENANTS } from '../programs/_shared/testing';
import { createCostHandlers } from './handlers';
import { costBody, costState, overhead, SECOND_PROGRAM, storedEntries } from './testing';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const as = (tenant: TenantName) => ({ caller: { tenant, role: 'marketer' as const } });
const post = (tenant: TenantName, body: Record<string, unknown>) => call(createCostHandlers(harness.deps).collection.POST, { ...as(tenant), body });
const withdraw = (tenant: TenantName, id: string) => call(createCostHandlers(harness.deps).item.DELETE, { ...as(tenant), id });

/** Records an entry that has to succeed. */
async function record(tenant: TenantName, body: Record<string, unknown>) {
  const response = await post(tenant, costBody(tenant, body));
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body as { entry: { id: string }; superseded_ids: string[]; subset_period_warning: boolean };
}

const statuses = async (tenant: TenantName, dropKey: string) =>
  Object.fromEntries((await storedEntries(harness, tenant, dropKey)).map(({ id, status, superseded_by_id }) => [id, [status, superseded_by_id]]));

const audits = (tenant: TenantName, ids: string[]) =>
  harness.sql<{ target_id: string; actor_user_id: string; by: string | null; row: string }>(
    TENANTS[tenant].org_id,
    `select target_id, actor_user_id, metadata_json ->> 'superseded_by_id' as by, a::text as row
     from audit_log a where action = 'cost.superseded' and target_type = 'cost_entry' and target_id = any($1) order by target_id`,
    [ids],
  );

const FIRST_HALF = { period_start: '2026-10-01', period_end: '2026-10-15' };
const SECOND_HALF = { period_start: '2026-10-16', period_end: '2026-10-31' };

describe.each(EACH_TENANT)('$tenant: recording an actual', ({ tenant }) => {
  it('supersedes the earlier actual of the same target and period', async () => {
    const drop_key = uuidv7();
    const { entry: old } = await record(tenant, { drop_key, cash_cents: 500, note: 'Synthetic private remark' });
    const { entry, superseded_ids } = await record(tenant, { drop_key, cash_cents: 700 });
    expect(superseded_ids).toEqual([old.id]);
    expect(await statuses(tenant, drop_key)).toEqual({ [old.id]: ['superseded', entry.id], [entry.id]: ['active', null] });

    const rows = await audits(tenant, [old.id, entry.id]);
    expect(rows).toMatchObject([{ target_id: old.id, actor_user_id: idOf(tenant, 'auth.user'), by: entry.id }]);
    expect(rows[0]?.row).not.toContain('private remark');
  });

  it('supersedes every preset inside its period', async () => {
    const drop_key = uuidv7();
    const presets: string[] = [];
    for (const period of [{}, FIRST_HALF, SECOND_HALF]) presets.push((await record(tenant, { drop_key, entry_kind: 'preset', ...period })).entry.id);
    const { entry, superseded_ids, subset_period_warning } = await record(tenant, { drop_key });
    expect([...superseded_ids].sort()).toEqual([...presets].sort());
    expect(subset_period_warning).toBe(false);
    expect(await statuses(tenant, drop_key)).toEqual({
      ...Object.fromEntries(presets.map((id) => [id, ['superseded', entry.id]])), [entry.id]: ['active', null],
    });
    expect((await audits(tenant, presets)).map(({ target_id, by }) => [target_id, by])).toEqual([...presets].sort().map((id) => [id, entry.id]));
  });
});

describe('leaves alone', () => {
  const shared = overhead(idOf('hive', 'program'));
  it.each<[string, Record<string, unknown>, Record<string, unknown>, TenantName?]>([
    ['another drop key', { drop_key: `other-${uuidv7()}` }, {}],
    ['another bucket', { source_bucket_id: idOf('hive', 'source_bucket', { key: 'linkedin' }) }, {}],
    ['the link of the bucket', { scope_kind: 'placement_ref', source_bucket_id: null, placement_ref_id: idOf('hive', 'placement_ref') }, {}],
    ['another period', { period_start: '2026-11-01', period_end: '2026-11-30' }, {}],
    ['another program', shared, overhead(SECOND_PROGRAM)],
    ['another tenant', overhead(idOf('nonHive', 'program')), shared, 'nonHive'],
    ['an actual, when a preset follows it', {}, { entry_kind: 'preset' }],
  ])('%s', async (_, earlierBody, laterBody, earlierTenant = 'hive') => {
    const drop_key = uuidv7();
    const { entry: earlier } = await record(earlierTenant, { drop_key, ...earlierBody });
    const { superseded_ids } = await record('hive', { drop_key, ...laterBody });
    expect(superseded_ids).toEqual([]);
    const stored = await harness.sql(TENANTS[earlierTenant].org_id, 'select status, superseded_by_id from cost_entry where id = $1', [earlier.id]);
    expect(stored).toEqual([{ status: 'active', superseded_by_id: null }]);
    expect(await audits(earlierTenant, [earlier.id])).toEqual([]);
  });
});

describe('one transaction', () => {
  it('marks the old entries before it inserts the new one', async () => {
    const drop_key = uuidv7();
    await record('hive', { drop_key, entry_kind: 'preset', ...FIRST_HALF }); // another kind and period: the unique index would not object
    await record('hive', { drop_key });
    await harness.sql(TENANTS.hive.org_id, `
      create function refuse_second_active() returns trigger language plpgsql as $$ begin
        if exists (select 1 from cost_entry c where c.drop_key = new.drop_key and c.status = 'active') then raise exception 'still active'; end if;
        return new;
      end $$;
      create trigger refuse_second_active before insert on cost_entry for each row execute function refuse_second_active()`);
    try {
      const { entry } = await record('hive', { drop_key });
      expect((await storedEntries(harness, 'hive', drop_key)).filter(({ status }) => status === 'active').map(({ id }) => id)).toEqual([entry.id]);
      // The trigger does object to the opposite order.
      const insertFirst = harness.sql(TENANTS.hive.org_id, `
        insert into cost_entry (org_id, id, program_id, scope_kind, source_bucket_id, drop_key, period_start, period_end, entry_kind,
          allocation_mode, cash_cents, labor_minutes, currency, provenance)
        select org_id, $2, program_id, scope_kind, source_bucket_id, drop_key, period_start, period_end, 'preset',
          allocation_mode, cash_cents, labor_minutes, currency, provenance from cost_entry where id = $1`, [entry.id, uuidv7()]);
      await expect(insertFirst).rejects.toThrow('still active');
    } finally {
      await harness.sql(TENANTS.hive.org_id, 'drop function refuse_second_active() cascade');
    }
  });

  it.each(['cost_entry', 'audit_log'])('leaves the old entry active when the insert into %s fails', async (table) => {
    const body = costBody('hive', { drop_key: uuidv7() });
    expect((await post('hive', body)).status).toBe(201);
    const before = await costState(harness, 'hive');
    const { status } = await whileInsertsFail(harness, 'hive', table, () => post('hive', body));
    expect(status).toBe(500);
    expect(await costState(harness, 'hive')).toEqual(before);
  });

  it.each([{ earlier: 'an earlier entry', kinds: ['preset', 'actual'] }, { earlier: 'none', kinds: [] }])(
    'leaves one active entry when two actuals overlap, with $earlier', async ({ kinds }) => {
      const drop_key = uuidv7();
      for (const entry_kind of kinds) await record('hive', { drop_key, entry_kind });
      const send = (cash_cents: number) => () => post('hive', costBody('hive', { drop_key, cash_cents }));
      const answers = await overlapping(harness, 'hive', { table: 'program', id: idOf('hive', 'program') }, [send(1), send(2)]);
      const accepted = answers.filter(({ status }) => status === 201).map(({ body }) => body.entry.id);
      expect(accepted.length).toBeGreaterThan(0);
      expect(answers.every(({ status }) => status === 201 || status === 409)).toBe(true);

      const stored = await storedEntries(harness, 'hive', drop_key);
      expect(stored).toHaveLength(kinds.length + accepted.length); // a refused request leaves nothing behind
      const active = stored.filter(({ status }) => status === 'active');
      expect(active).toHaveLength(1);
      expect(accepted).toContain(active[0]?.id);
    },
  );
});

describe('an actual for only a part of the earlier period', () => {
  const OVERLAP = { period_start: '2026-10-16', period_end: '2026-11-15' };
  async function replacePart(earlier: Record<string, unknown>, later: Record<string, unknown>) {
    const drop_key = uuidv7();
    const { entry } = await record('hive', { drop_key, ...earlier });
    const result = await record('hive', { drop_key, ...later });
    return { ...result, earlier: (await statuses('hive', drop_key))[entry.id] };
  }

  it('warns, and the preset stays active', async () => {
    expect(await replacePart({ entry_kind: 'preset' }, FIRST_HALF)).toMatchObject({
      subset_period_warning: true, superseded_ids: [], earlier: ['active', null],
    });
  });

  it('gives no warning when it covers the preset completely', async () => {
    expect(await replacePart({ entry_kind: 'preset', ...FIRST_HALF }, {})).toMatchObject({ subset_period_warning: false });
  });

  it('deletes nothing when the earlier entry is an actual or the periods only overlap', async () => {
    expect(await replacePart({}, FIRST_HALF)).toMatchObject({ superseded_ids: [], earlier: ['active', null] });
    expect(await replacePart({ entry_kind: 'preset' }, OVERLAP)).toMatchObject({ superseded_ids: [], earlier: ['active', null] });
  });

  // Both actuals count, so the shared days would otherwise be added up unannounced.
  it.each([
    ['inside', {}, FIRST_HALF],
    ['around', FIRST_HALF, {}],
    ['across the end of', {}, OVERLAP],
  ])('warns when it lies %s the period of another actual', async (_, earlier, later) => {
    expect((await replacePart(earlier, later)).subset_period_warning).toBe(true);
  });

  it('warns when it also reaches beyond the preset', async () => {
    expect((await replacePart({ entry_kind: 'preset' }, OVERLAP)).subset_period_warning).toBe(true);
  });

  it('gives no warning for the days right after an earlier entry, nor for a new preset', async () => {
    expect((await replacePart(FIRST_HALF, SECOND_HALF)).subset_period_warning).toBe(false);
    expect((await replacePart({}, { entry_kind: 'preset', ...FIRST_HALF })).subset_period_warning).toBe(false);
  });

  it('warns for a link that covers a part of the preset of its bucket, and only then', async () => {
    const [link] = await harness.sql<{ id: string; source_bucket_id: string }>(TENANTS.hive.org_id, 'select id, source_bucket_id from placement_ref limit 1');
    const ofLink = { scope_kind: 'placement_ref', source_bucket_id: null, placement_ref_id: link?.id };
    const ofBucket = { entry_kind: 'preset', source_bucket_id: link?.source_bucket_id };
    expect(await replacePart(ofBucket, { ...ofLink, ...FIRST_HALF })).toMatchObject({ subset_period_warning: true, earlier: ['active', null] });
    expect(await replacePart(ofBucket, ofLink)).toMatchObject({ subset_period_warning: false, earlier: ['active', null] });
  });
});

describe.each(EACH_TENANT)('$tenant: withdrawing', ({ tenant }) => {
  it('keeps the entry as superseded without a replacement, audited once', async () => {
    const drop_key = uuidv7();
    const { entry } = await record(tenant, { drop_key });
    expect(await withdraw(tenant, entry.id)).toMatchObject({ status: 204, body: null });
    await withdraw(tenant, entry.id);
    expect(await statuses(tenant, drop_key)).toEqual({ [entry.id]: ['superseded', null] });
    expect(await audits(tenant, [entry.id])).toMatchObject([{ actor_user_id: idOf(tenant, 'auth.user'), by: null }]);

    const { entry: next, superseded_ids } = await record(tenant, { drop_key });
    expect(superseded_ids).toEqual([]);
    expect(await statuses(tenant, drop_key)).toEqual({ [entry.id]: ['superseded', null], [next.id]: ['active', null] });
  });

  it('does not make a replaced entry forget its replacement', async () => {
    const drop_key = uuidv7();
    const { entry: old } = await record(tenant, { drop_key });
    const { entry } = await record(tenant, { drop_key });
    const before = await costState(harness, tenant);
    await withdraw(tenant, old.id);
    expect(await costState(harness, tenant)).toEqual(before);
    expect(await statuses(tenant, drop_key)).toEqual({ [old.id]: ['superseded', entry.id], [entry.id]: ['active', null] });
  });

  it('changes nothing when the audit row cannot be written', async () => {
    const { entry } = await record(tenant, { drop_key: uuidv7() });
    const before = await costState(harness, tenant);
    expect((await whileInsertsFail(harness, tenant, 'audit_log', () => withdraw(tenant, entry.id))).status).toBe(500);
    expect(await costState(harness, tenant)).toEqual(before);
  });
});
