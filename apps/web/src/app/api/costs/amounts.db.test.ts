import { LinkInspectorDtoSchema } from '@waggle/contracts/dtos';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EACH_TENANT, otherTenant } from '../links/testing';
import { call, createHarness, type Harness, idOf, type TenantName, TENANTS } from '../programs/_shared/testing';
import { createViewHandlers } from '../views/handlers';
import { createCostHandlers } from './handlers';
import { costBody, costState, overhead, SECOND_PROGRAM, storedEntries } from './testing';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const record = (tenant: TenantName, overrides: Record<string, unknown> = {}) =>
  call(createCostHandlers(harness.deps).collection.POST, { caller: { tenant, role: 'marketer' }, body: costBody(tenant, { drop_key: uuidv7(), ...overrides }) });
const read = (tenant: TenantName, id: string) => call(createCostHandlers(harness.deps).item.GET, { caller: { tenant, role: 'marketer' }, id });

async function expectRefused(tenant: TenantName, overrides: Record<string, unknown>, status: number, code: string) {
  const before = await costState(harness, tenant);
  expect(await record(tenant, overrides)).toMatchObject({ status, body: { error: { code } } });
  expect(await costState(harness, tenant)).toEqual(before);
}

describe('loaded cents', () => {
  // The tenant without a labor rate, so that nothing but the numbers below can enter the sum.
  it.each([
    { cash: 1000, minutes: 90, rate: 3000, inKind: 250, loaded: 5750, why: 'cash, labor and in-kind add up' },
    { cash: 0, minutes: 1, rate: 29, inKind: 0, loaded: 0, why: 'less than half a cent rounds down' },
    { cash: 0, minutes: 1, rate: 30, inKind: 0, loaded: 1, why: 'half a cent rounds up' },
    { cash: 0, minutes: 1, rate: 89, inKind: 0, loaded: 1, why: '1.48 rounds down' },
    { cash: 0, minutes: 7, rate: 90, inKind: 0, loaded: 11, why: '10.5 rounds up, not to even' },
    { cash: 10, minutes: 1, rate: 90, inKind: 10, loaded: 22, why: 'only the labor is rounded' },
    { cash: 0, minutes: 600_000, rate: 10_000, inKind: 0, loaded: 100_000_000, why: 'the product exceeds 32 bits' },
  ])('$loaded: $why', async ({ cash, minutes, rate, inKind, loaded }) => {
    const { status, body } = await record('nonHive', { cash_cents: cash, labor_minutes: minutes, labor_rate_cents: rate, in_kind_cents: inKind });
    expect(status).toBe(201);
    const expected = { cash_cents: cash, labor_minutes: minutes, labor_rate_cents_snapshot: rate, in_kind_cents: inKind, loaded_cents: loaded };
    expect(body.entry).toMatchObject(expected);
    expect((await read('nonHive', body.entry.id)).body).toMatchObject(expected);
  });
});

describe('the labor rate', () => {
  it('comes from the program, and a later change of it is not retroactive', async () => {
    const labor = { ...overhead(SECOND_PROGRAM), cash_cents: 0, labor_minutes: 90 };
    const { status, body } = await record('hive', labor);
    expect(status).toBe(201);
    expect(body.entry).toMatchObject({ labor_rate_cents_snapshot: 3000, loaded_cents: 4500 });

    await harness.sql(TENANTS.hive.org_id, 'update program set default_labor_rate_cents = 6000 where id = $1', [SECOND_PROGRAM]);
    expect((await record('hive', labor)).body.entry).toMatchObject({ labor_rate_cents_snapshot: 6000, loaded_cents: 9000 });
    expect((await read('hive', body.entry.id)).body).toMatchObject({ labor_rate_cents_snapshot: 3000, loaded_cents: 4500 });
  });

  it('of the request wins over the one of the program', async () => {
    const { body } = await record('hive', { cash_cents: 0, labor_minutes: 60, labor_rate_cents: 1200 });
    expect(body.entry).toMatchObject({ labor_rate_cents_snapshot: 1200, loaded_cents: 1200 });
  });

  it.each([{ rate: undefined }, { rate: null }])('is required for labor in a program without one ($rate)', async ({ rate }) => {
    await expectRefused('nonHive', { labor_minutes: 90, labor_rate_cents: rate }, 422, 'labor_rate_required');
  });

  it('is not needed for cash alone', async () => {
    const { status, body } = await record('nonHive', { cash_cents: 1234 });
    expect(status).toBe(201);
    expect(body.entry).toMatchObject({ loaded_cents: 1234, labor_minutes: 0, labor_rate_cents_snapshot: null });
  });
});

describe('amounts are bounded, non-negative integers', () => {
  const FIELDS = ['cash_cents', 'in_kind_cents', 'labor_minutes', 'labor_rate_cents'];
  const VALUES = [-1, 0.5, '100', Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1];
  it.each(FIELDS.flatMap((field) => VALUES.map((value) => ({ field, value }))))('refuses $value as $field', async ({ field, value }) => {
    await expectRefused('hive', { labor_minutes: 10, [field]: value }, 400, 'invalid_request');
  });

  it.each(['labor_minutes', 'labor_rate_cents'])('refuses a %s beyond its 32-bit column', async (field) => {
    await expectRefused('hive', { labor_minutes: 10, [field]: 2 ** 31 }, 400, 'invalid_request');
  });

  it.each([undefined, null])('refuses cash %s instead of reading it as zero', async (cash_cents) => {
    await expectRefused('hive', { cash_cents }, 400, 'invalid_request');
  });
});

describe.each(EACH_TENANT)('$tenant', ({ tenant }) => {
  const currency = { hive: 'USD', nonHive: 'EUR' };

  it('stores the currency of the program, named or not', async () => {
    for (const named of [{}, { currency: currency[tenant] }]) {
      expect((await record(tenant, named)).body.entry).toMatchObject({ currency: currency[tenant] });
    }
  });

  it('refuses any other currency', async () => {
    await expectRefused(tenant, { currency: currency[otherTenant(tenant)] }, 422, 'currency_mismatch');
  });

  it.each([
    { allocation_mode: 'carve_out', replaces_preset: true },
    { allocation_mode: 'carve_out', replaces_preset: false },
    { allocation_mode: 'additive', replaces_preset: true },
    { allocation_mode: 'additive', replaces_preset: false },
  ])('stores $allocation_mode with replaces_preset=$replaces_preset as given', async (given) => {
    const { body } = await record(tenant, given);
    const stored = await harness.sql(TENANTS[tenant].org_id, 'select allocation_mode, replaces_preset from cost_entry where id = $1', [body.entry.id]);
    expect(stored).toEqual([given]);
  });

  it('shows an explicit zero as an actual cost, unlike no entry', async () => {
    const placement = idOf(tenant, 'placement_ref');
    const cost = async () => {
      const { body } = await call(createViewHandlers(harness.deps).link.GET, { caller: { tenant, role: 'marketer' }, id: placement });
      return LinkInspectorDtoSchema.parse(body).cost;
    };
    expect(await cost()).toMatchObject({ status: 'uncosted', loaded_cents: null });
    const scope = { scope_kind: 'placement_ref', source_bucket_id: null, placement_ref_id: placement };
    expect((await record(tenant, { ...scope, cash_cents: 0 })).status).toBe(201);
    expect(await cost()).toMatchObject({ status: 'actual', loaded_cents: 0, cash_cents: 0 });
  });
});

describe('what a cost belongs to', () => {
  const bucket = idOf('hive', 'source_bucket');
  const placement = idOf('hive', 'placement_ref');

  it('shared overhead needs a drop key', async () => {
    await expectRefused('hive', { ...overhead(idOf('hive', 'program')), drop_key: null }, 422, 'drop_key_required');
    await expectRefused('hive', { ...overhead(idOf('hive', 'program')), drop_key: undefined }, 422, 'drop_key_required');
    await expectRefused('hive', { ...overhead(idOf('hive', 'program')), drop_key: '  ' }, 400, 'invalid_request');
    const dropKey = uuidv7();
    expect((await record('hive', { ...overhead(idOf('hive', 'program')), drop_key: dropKey })).status).toBe(201);
    expect(await storedEntries(harness, 'hive', dropKey)).toHaveLength(1);
  });

  it.each([
    ['a bucket cost without a bucket', { source_bucket_id: null }],
    ['a bucket cost that also names a placement', { placement_ref_id: placement }],
    ['a placement cost that names a bucket', { scope_kind: 'placement_ref' }],
    ['a campaign cost without a campaign', { scope_kind: 'campaign', source_bucket_id: null }],
    ['shared overhead that names a bucket', { scope_kind: 'shared_overhead', source_bucket_id: bucket }],
  ])('refuses %s', async (_, overrides) => {
    await expectRefused('hive', overrides, 422, 'scope_target_mismatch');
  });

  it.each([
    ['another tenant', { source_bucket_id: idOf('nonHive', 'source_bucket') }],
    ['another program', { program_id: SECOND_PROGRAM }],
    ['nobody', { source_bucket_id: uuidv7() }],
  ])('refuses a bucket of %s', async (_, overrides) => {
    await expectRefused('hive', overrides, 422, 'invalid_reference');
  });

  it('refuses a period that ends before it starts, but not a single day', async () => {
    await expectRefused('hive', { period_start: '2026-10-02', period_end: '2026-10-01' }, 422, 'invalid_period');
    await expectRefused('hive', { period_start: '2026-02-30', period_end: '2026-03-01' }, 400, 'invalid_request');
    const { status, body } = await record('hive', { period_start: '2026-10-01', period_end: '2026-10-01' });
    expect(status).toBe(201);
    expect(body.entry).toMatchObject({ period_start: '2026-10-01', period_end: '2026-10-01' });
  });
});
