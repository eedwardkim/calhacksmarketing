import { ProgramSettingsSchema } from '@waggle/contracts/dtos';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, type CallOptions, createHarness, type Harness, idOf, TENANTS } from './_shared/testing';
import { createProgramHandlers } from './handlers';

// Ordinary settings, the slug and the life of a program. See governed-settings.db.test.ts for the rest.

const ORG = TENANTS.hive.org_id;
const LINKED = idOf('hive', 'program'); // has a published link; every other program here has none
let harness: Harness;

beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const list = (options?: CallOptions) => call(createProgramHandlers(harness.deps).collection.GET, options);
const create = (body: unknown, options?: CallOptions) => call(createProgramHandlers(harness.deps).collection.POST, { body, ...options });
const read = (id: string) => call(createProgramHandlers(harness.deps).item.GET, { id });
const patch = (id: string, body: unknown) => call(createProgramHandlers(harness.deps).item.PATCH, { id, body });
const remove = (id: string) => call(createProgramHandlers(harness.deps).item.DELETE, { id });

const required = (slug: string) => ({ slug, name: 'Spring launch', timezone: 'Europe/Berlin', currency: 'EUR', audience_age_policy: 'adult_18_plus' });

async function newProgram(slug = `p-${uuidv7()}`): Promise<string> {
  const { status, body } = await create(required(slug));
  expect(status).toBe(201);
  return body.id;
}
const column = async (id: string, name: 'slug' | 'currency' | 'name') =>
  (await harness.sql<Record<string, string>>(ORG, `select ${name} from program where id = $1`, [id]))[0]?.[name];

describe('create, read and list', () => {
  it('starts with the most private settings unless told otherwise', async () => {
    const { status, body } = await create(required('spring-defaults'));
    expect(status).toBe(201);
    expect(ProgramSettingsSchema.parse(body)).toMatchObject({
      ...required('spring-defaults'), privacy_mode: 'M0', cookie_mode: 'off', review_window_active: false, current_state: 'pre_open',
      allow_bare_fallback: true, decision_blindness_enabled: false, default_labor_rate_cents: null, program_end_at: null,
    });
    expect((await read(body.id)).body).toEqual(body);
    expect((await list()).body.items).toContainEqual(body);
  });

  it('stores every optional setting', async () => {
    const settings = {
      series_key: 'spring_series', default_labor_rate_cents: 2500, allow_bare_fallback: false, decision_blindness_enabled: true,
      privacy_policy_approved_at: '2026-08-01T00:00:00.000Z', privacy_policy_version: '2026-08', current_state: 'open', program_end_at: '2027-05-01T00:00:00.000Z',
    };
    const { status, body } = await create({ ...required('spring-full'), ...settings });
    expect({ status, body }).toMatchObject({ status: 201, body: settings });
  });

  it('needs somebody to state the audience', async () => {
    const { audience_age_policy: _omitted, ...rest } = required('spring-no-audience');
    expect((await create(rest)).status).toBe(400);
  });

  it('keeps a slug unique inside one organization, not across organizations', async () => {
    await newProgram('shared-slug');
    expect(await create(required('shared-slug'))).toMatchObject({ status: 409, body: { error: { code: 'slug_taken' } } });
    expect(await harness.sql(ORG, `select 1 from program where slug = 'shared-slug'`)).toHaveLength(1);
    expect((await create(required('shared-slug'), { caller: { tenant: 'nonHive', role: 'admin' } })).status).toBe(201);
  });

  it('uses the only membership when the request names no organization', async () => {
    const { status, body } = await list({ orgId: null });
    expect(status).toBe(200);
    expect(body.items.map((item: { id: string }) => item.id)).toContain(LINKED);
  });
});

describe('update', () => {
  it('changes the named settings and leaves the others alone', async () => {
    const id = await newProgram();
    const before = (await read(id)).body;
    const change = { name: 'Autumn launch', timezone: 'America/New_York', currency: 'USD', default_labor_rate_cents: 0, program_end_at: '2027-06-01T00:00:00.000Z' };
    expect(await patch(id, change)).toMatchObject({ status: 200, body: { ...before, ...change } });
    expect((await patch(id, { default_labor_rate_cents: null, program_end_at: null })).status).toBe(200);
    expect((await read(id)).body).toEqual({ ...before, ...change, default_labor_rate_cents: null, program_end_at: null });
  });

  it.each([
    { timezone: 'Mars/Olympus' }, { timezone: '+02:00' }, { currency: 'eur' }, { currency: 'EURO' }, { default_labor_rate_cents: -1 },
    { default_labor_rate_cents: 12.5 }, { default_labor_rate_cents: 3_000_000_000 }, { name: '' }, { slug: 'Upper-Case' }, { slug: '-dash' },
    { program_end_at: '2027-05-01T00:00:00' }, { current_state: 'archived' }, { privacy_mode: 'M3' }, { cookie_mode: 'always' }, { audience_age_policy: 'anyone' },
    { goals_json: {} }, { sealed_at: '2026-10-01T00:00:00Z' }, { active_attribution_run_id: uuidv7() },
  ])('answers 400 to %j', async (body) => {
    const id = await newProgram();
    const before = (await read(id)).body;
    expect((await patch(id, body)).status).toBe(400);
    expect((await create({ ...required('invalid-value'), ...body })).status).toBe(400);
    expect((await read(id)).body).toEqual(before);
  });

  it('records a change of state in the audit log', async () => {
    const id = await newProgram();
    expect((await patch(id, { current_state: 'open' })).status).toBe(200);
    expect(await harness.sql(ORG, 'select action, target_type from audit_log where target_id = $1', [id])).toEqual([
      { action: 'program.state_changed', target_type: 'program' },
    ]);
  });

  it('refuses another currency once costs are recorded', async () => {
    const id = await newProgram();
    await harness.sql(
      ORG,
      `insert into cost_entry (org_id, id, program_id, scope_kind, drop_key, period_start, period_end, entry_kind, allocation_mode, cash_cents, labor_minutes, currency, provenance)
       values ($1, $2, $3, 'shared_overhead', 'print', '2026-10-01', '2026-10-02', 'actual', 'additive', 100, 0, 'EUR', 'first_party')`,
      [ORG, uuidv7(), id],
    );
    expect((await patch(id, { currency: 'USD' })).status).toBe(422);
    expect(await column(id, 'currency')).toBe('EUR');
    expect((await patch(id, { currency: 'EUR', name: 'Same currency' })).status).toBe(200);
  });
});

describe('the slug', () => {
  const insertEvent = (id: string) =>
    harness.sql(
      ORG,
      `insert into event (org_id, occurred_at, id, event_id, event_type, schema_version, program_id, payload_json, provenance)
       values ($1, '2026-10-01T00:00:00Z', $2, $3, 'arrival', 1, $4, '{}', 'origin_measured')`,
      [ORG, uuidv7(), `event-${id}`, id],
    );
  /** `status` is that of the binding. The link itself is retired, as an active one would need an active binding. */
  const insertLink = async (id: string, status: 'active' | 'retired') => {
    const [bucketId, placementId] = [uuidv7(), uuidv7()];
    const code = status === 'active' ? 'ABCDEF1' : 'ABCDEF2';
    await harness.sql(ORG, `insert into source_bucket (org_id, id, program_id, key, name, channel_group) values ($1, $2, $3, 'posters', 'Posters', 'Offline')`, [ORG, bucketId, id]);
    await harness.sql(
      ORG,
      `insert into placement_ref (org_id, id, program_id, source_bucket_id, ref_code, label, is_universal_default, published_form, destination_id, status, retired_at)
       values ($1, $2, $3, $4, $5, 'Posters', false, 'wrapped', $6, 'retired', now())`,
      [ORG, placementId, id, bucketId, code, idOf('hive', 'destination')],
    );
    await harness.sql(
      ORG,
      `insert into short_binding (org_id, id, host_id, code, code_kind, placement_ref_id, status, schedule_json) values ($1, $2, $3, $4, 'canonical', $5, $6, '{}')`,
      [ORG, uuidv7(), idOf('hive', 'host'), code, placementId, status],
    );
  };

  it('can change while nothing depends on it, also after a link was retired', async () => {
    const id = await newProgram();
    await insertLink(id, 'retired');
    expect(await patch(id, { slug: 'renamed-early' })).toMatchObject({ status: 200, body: { slug: 'renamed-early' } });
  });

  it.each([
    ['an active short binding', (id: string) => insertLink(id, 'active')],
    ['an event', insertEvent],
  ])('is fixed once the program has %s', async (_name, arrange) => {
    const id = await newProgram();
    const slug = await column(id, 'slug');
    await arrange(id);
    expect(await patch(id, { slug: 'renamed-late', name: 'Renamed' })).toMatchObject({ status: 409, body: { error: { code: 'program_slug_immutable' } } });
    expect([await column(id, 'slug'), await column(id, 'name')]).toEqual([slug, 'Spring launch']);
    expect((await patch(id, { slug, name: 'Renamed' })).status).toBe(200); // sending the same slug back is no change
  });
});

describe('delete', () => {
  it('removes an unused program', async () => {
    const id = await newProgram();
    expect(await remove(id)).toMatchObject({ status: 204, body: null });
    expect((await read(id)).status).toBe(404);
    expect((await remove(id)).status).toBe(404);
  });

  it('answers 409 while other data depends on the program', async () => {
    expect(await remove(LINKED)).toMatchObject({ status: 409, body: { error: { code: 'in_use' } } });
    expect((await read(LINKED)).status).toBe(200);
  });
});
