import { DISABLED_MANIFEST } from '@waggle/connector-sdk';
import type { Role } from '@waggle/contracts/enums';
import { withTenantTx } from '@waggle/db';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { untilWaiting } from '../links/testing';
import { call, createHarness, type Harness, idOf, type TenantName, TENANTS } from '../programs/_shared/testing';
import { createStageHandlers } from './handlers';

// What a stage means to stored conversions: its key and whether a subject can enter it twice. The
// connection of `nonHive` reports repeat conversions, the one of `hive` does not.

const HIVE_PROGRAM = idOf('hive', 'program');
const HIVE_OTHER_PROGRAM = idOf('hive', 'program', { series_key: undefined }); // the organization's second program has no series
let harness: Harness;

beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const asOwner = (tenant: TenantName) => ({ caller: { tenant, role: 'owner' as const } });
const valid = (tenant: TenantName, extra: Record<string, unknown> = {}) => ({
  program_id: idOf(tenant, 'program'), key: `s-${uuidv7()}`, label: 'Upgraded', position: 20, stage_kind: 'subject_conversion', is_terminal: false,
  is_reversible: true, is_funnel_eligible: true, is_repeatable: false, is_decision_blind: false, supports_section_progress: false, ...extra,
});

const create = (tenant: TenantName, extra?: Record<string, unknown>) =>
  call(createStageHandlers(harness.deps).collection.POST, { ...asOwner(tenant), body: valid(tenant, extra) });
const patch = (tenant: TenantName, id: string, body: unknown) => call(createStageHandlers(harness.deps).item.PATCH, { ...asOwner(tenant), id, body });
const remove = (tenant: TenantName, id: string) => call(createStageHandlers(harness.deps).item.DELETE, { ...asOwner(tenant), id });

async function newStage(tenant: TenantName, extra?: Record<string, unknown>): Promise<string> {
  const { status, body } = await create(tenant, extra);
  expect(status).toBe(201);
  return body.id;
}
const stored = async (tenant: TenantName, id: string) =>
  (await harness.sql(TENANTS[tenant].org_id, 'select key, is_repeatable, entry_semantics from program_stage where id = $1', [id]))[0];
const countStages = async (tenant: TenantName) => (await harness.sql(TENANTS[tenant].org_id, 'select 1 from program_stage')).length;

describe('is_repeatable and entry_semantics', () => {
  it.each([
    { is_repeatable: true, entry_semantics: 'repeatable' },
    { is_repeatable: false, entry_semantics: 'first_entry_only' },
  ])('are stored as a pair: $is_repeatable and $entry_semantics', async (pair) => {
    const { is_repeatable } = pair;
    const derived = await newStage('nonHive', { is_repeatable });
    const explicit = await newStage('nonHive', pair);
    expect([await stored('nonHive', derived), await stored('nonHive', explicit)]).toMatchObject([pair, pair]);

    const opposite = { is_repeatable: !is_repeatable, entry_semantics: is_repeatable ? 'first_entry_only' : 'repeatable' };
    expect((await patch('nonHive', derived, { is_repeatable: !is_repeatable })).body).toMatchObject(opposite);
    expect(await stored('nonHive', derived)).toMatchObject(opposite);

    const before = await countStages('nonHive');
    expect((await create('nonHive', { is_repeatable, entry_semantics: opposite.entry_semantics })).status).toBe(422);
    expect((await patch('nonHive', explicit, { entry_semantics: opposite.entry_semantics })).status).toBe(422);
    expect(await countStages('nonHive')).toBe(before);
    expect(await stored('nonHive', explicit)).toMatchObject(pair);
  });
});

async function connectAs(tenant: TenantName, programId: string, status: string, manifest: object): Promise<string> {
  const [orgId, id] = [TENANTS[tenant].org_id, uuidv7()];
  await harness.sql(
    orgId,
    `insert into connection (org_id, id, program_id, connector_type, display_name, capability_manifest_json, status) values ($1, $2, $3, 'webhook-generic', 'Orders', $4, $5)`,
    [orgId, id, programId, JSON.stringify(manifest), status],
  );
  return id;
}

// Each says yes to the one question that is asked, but nobody can tell what else it means.
describe.each([
  { tenant: 'hive', flag: 'is_repeatable', capability: 'supports_repeat_conversions', code: 'repeat_conversions_unsupported' },
  { tenant: 'nonHive', flag: 'is_decision_blind', capability: 'supports_decision_blindness', code: 'decision_blindness_unsupported' },
] as const)('$flag and a manifest that cannot be read', ({ tenant, flag, capability, code }) => {
  const GOOD = { ...DISABLED_MANIFEST, data_provenance_class: 'client_supplied', [capability]: true };
  const { audience_age_policy: _omitted, ...INCOMPLETE } = GOOD;
  const DAMAGED = { ...GOOD, data_provenance_class: 'guessed' };

  it.each([['only the flag', { [capability]: true }], ['a missing field', INCOMPLETE], ['an unknown value', DAMAGED]])('refuses %s', async (_, manifest) => {
    const connectionId = await connectAs(tenant, idOf(tenant, 'program'), 'active', manifest);
    const before = await countStages(tenant);
    expect(await create(tenant, { [flag]: true })).toMatchObject({ status: 422, body: { error: { code } } });
    expect(await countStages(tenant)).toBe(before);
    await harness.sql(TENANTS[tenant].org_id, 'delete from connection where id = $1', [connectionId]);
  });

  it.each([['before', [DAMAGED, GOOD]], ['after', [GOOD, DAMAGED]]])('is not hidden by one that comes %s a good one', async (_, manifests) => {
    const ids = [];
    for (const manifest of manifests) ids.push(await connectAs(tenant, idOf(tenant, 'program'), 'active', manifest));
    expect((await create(tenant, { [flag]: true })).status).toBe(201);
    await harness.sql(TENANTS[tenant].org_id, 'delete from connection where id = any($1)', [ids]);
  });
});

describe('a repeatable stage', () => {
  const orgId = TENANTS.hive.org_id;
  const connect = (programId: string, status: string, supportsRepeats: unknown) =>
    connectAs('hive', programId, status, { ...DISABLED_MANIFEST, data_provenance_class: 'client_supplied', supports_repeat_conversions: supportsRepeats });

  it('needs a connection that reports repeat conversions', async () => {
    const before = await countStages('hive');
    expect(await create('hive', { is_repeatable: true })).toMatchObject({ status: 422, body: { error: { code: 'repeat_conversions_unsupported' } } });
    expect(await countStages('hive')).toBe(before);

    const id = await newStage('hive');
    expect((await patch('hive', id, { is_repeatable: true })).status).toBe(422);
    expect(await stored('hive', id)).toMatchObject({ is_repeatable: false, entry_semantics: 'first_entry_only' });
  });

  it.each([
    ['belongs to another program', HIVE_OTHER_PROGRAM, 'active', true],
    ['is not active yet', HIVE_PROGRAM, 'pending', true],
    ['is disabled', HIVE_PROGRAM, 'disabled', true],
    ['says so with a string', HIVE_PROGRAM, 'active', 'true'],
  ])('cannot rely on a connection that %s', async (_name, programId, status, supportsRepeats) => {
    const connectionId = await connect(programId, status, supportsRepeats);
    expect((await create('hive', { is_repeatable: true })).status).toBe(422);
    await harness.sql(orgId, 'delete from connection where id = $1', [connectionId]);
  });

  it('is accepted as soon as one active connection of the program supports it', async () => {
    const connectionId = await connect(HIVE_PROGRAM, 'active', true);
    expect((await create('hive', { is_repeatable: true })).status).toBe(201);
    await harness.sql(orgId, 'delete from connection where id = $1', [connectionId]);
  });
});

// V3 §2.4, entry 10 of the connector manifest: "decision_blind stages require this true". Only `hive` has it.
describe('a decision-blind stage', () => {
  const UNSUPPORTED = { status: 422, body: { error: { code: 'decision_blindness_unsupported' } } };
  const isBlind = async (tenant: TenantName, id: string) =>
    (await harness.sql(TENANTS[tenant].org_id, 'select is_decision_blind from program_stage where id = $1', [id]))[0]?.is_decision_blind;

  it('needs a connection that supports decision blindness', async () => {
    const before = await countStages('nonHive');
    expect(await create('nonHive', { is_decision_blind: true })).toMatchObject(UNSUPPORTED);
    expect(await countStages('nonHive')).toBe(before);

    const id = await newStage('nonHive');
    expect(await patch('nonHive', id, { is_decision_blind: true })).toMatchObject(UNSUPPORTED);
    expect(await isBlind('nonHive', id)).toBe(false);
  });

  it('is accepted with one, when it is created and later', async () => {
    expect(await isBlind('hive', await newStage('hive', { is_decision_blind: true }))).toBe(true);
    const id = await newStage('hive');
    expect((await patch('hive', id, { is_decision_blind: true })).status).toBe(200);
    expect(await isBlind('hive', id)).toBe(true);
  });
});

// Showing it again reveals its counts to every reader (V3 §1), like switching off the setting of the program.
describe('making a decision-blind stage visible', () => {
  const ORG = TENANTS.hive.org_id;
  const edit = (id: string, body: object, caller: { role?: Role; signedInSecondsAgo?: number } = {}) =>
    call(createStageHandlers(harness.deps).item.PATCH, { id, body, caller: { tenant: 'hive', role: 'owner', ...caller } });
  const isBlind = async (id: string) =>
    (await harness.sql(ORG, 'select is_decision_blind from program_stage where id = $1', [id]))[0]?.is_decision_blind;
  const auditOf = (id: string) =>
    harness.sql(ORG, 'select action, actor_user_id, target_type, metadata_json from audit_log where target_id = $1', [id]);

  // Only the clock stands still, so an age of exactly 300 s cannot turn into 301 s during a request.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it.each<Role>(['marketer', 'outreach', 'analyst', 'reviewer', 'volunteer', 'partner'])('is refused to role %s', async (role) => {
    const id = await newStage('hive', { is_decision_blind: true });
    expect(await edit(id, { is_decision_blind: false }, { role })).toMatchObject({ status: 403, body: { error: { code: 'forbidden' } } });
    expect(await edit(id, { is_decision_blind: false, label: 'Renamed' }, { role })).toMatchObject({ status: 403, body: { error: { code: 'forbidden' } } });
    expect(await isBlind(id)).toBe(true);
    expect(await auditOf(id)).toEqual([]);
  });

  it.each<Role>(['owner', 'admin'])('takes role %s a sign-in of the last 300 s, and leaves one audit entry', async (role) => {
    const id = await newStage('hive', { is_decision_blind: true });
    expect(await edit(id, { is_decision_blind: false }, { role, signedInSecondsAgo: 301 })).toMatchObject({ status: 403, body: { error: { code: 'step_up_required' } } });
    expect(await isBlind(id)).toBe(true);
    expect(await auditOf(id)).toEqual([]);

    expect(await edit(id, { is_decision_blind: false }, { role, signedInSecondsAgo: 300 })).toMatchObject({ status: 200, body: { is_decision_blind: false } });
    expect(await isBlind(id)).toBe(false);
    expect(await auditOf(id)).toEqual([{
      action: 'privacy_mode.changed', actor_user_id: idOf('hive', 'auth.user'), target_type: 'program_stage',
      metadata_json: { from_is_decision_blind: true, to_is_decision_blind: false },
    }]);
  });

  it('leaves everything else to a marketer, long after signing in', async () => {
    const marketer = { role: 'marketer' as const, signedInSecondsAgo: 86_400 };
    const [open, blind] = [await newStage('hive'), await newStage('hive', { is_decision_blind: true })];
    expect((await edit(open, { is_decision_blind: false, label: 'Renamed' }, marketer)).status).toBe(200);
    expect((await edit(blind, { label: 'Renamed' }, marketer)).status).toBe(200);
    expect((await edit(blind, { is_decision_blind: true }, marketer)).status).toBe(200);
    expect((await edit(open, { is_decision_blind: true }, marketer)).status).toBe(200);
    expect([await isBlind(open), await isBlind(blind)]).toEqual([true, true]);
    expect([await auditOf(open), await auditOf(blind)]).toEqual([[], []]);
  });

  it('is refused when somebody hides the stage while the request is under way', async () => {
    const id = await newStage('hive');
    const { pending } = await withTenantTx(harness.db, ORG, async (trx) => {
      await trx.updateTable('program_stage').set({ is_decision_blind: true }).where('org_id', '=', ORG).where('id', '=', id).execute();
      const response = edit(id, { is_decision_blind: false }, { role: 'marketer' }); // still reads the old value
      await untilWaiting(harness, 'hive', 1);
      return { pending: response };
    });
    expect(await pending).toMatchObject({ status: 409, body: { error: { code: 'stage_blindness_changed' } } });
    expect(await isBlind(id)).toBe(true);
    expect(await auditOf(id)).toEqual([]);
  });

  it('is undone together with its audit entry when another field of the request is refused', async () => {
    const id = await newStage('hive', { is_decision_blind: true });
    expect((await edit(id, { is_decision_blind: false, sections: [{ section_key: 'basics', label: 'Basics', position: 1 }] })).status).toBe(422);
    expect(await isBlind(id)).toBe(true);
    expect(await auditOf(id)).toEqual([]);
  });
});

describe('a stage that conversions have entered', () => {
  async function convert(tenant: TenantName, stageId: string) {
    const [orgId, programId, subjectId] = [TENANTS[tenant].org_id, idOf(tenant, 'program'), uuidv7()];
    await harness.sql(
      orgId,
      `insert into subject (org_id, id, identity_namespace, external_subject_id, hmac_key_version, first_seen_program_id) values ($1, $2, 'origin', $3, 1, $4)`,
      [orgId, subjectId, `v1_${subjectId}`, programId],
    );
    await harness.sql(
      orgId,
      `insert into conversion (org_id, id, program_id, subject_id, stage_id, entered_at, current_state) values ($1, $2, $3, $4, $5, '2026-10-01T12:00:00Z', 'withdrawn')`,
      [orgId, uuidv7(), programId, subjectId, stageId],
    );
  }

  it.each([true, false])('keeps its key and repeatability (is_repeatable: %s)', async (is_repeatable) => {
    const id = await newStage('nonHive', { is_repeatable });
    expect((await patch('nonHive', id, { key: `free-${id}` })).status).toBe(200); // both are free before the first conversion
    await convert('nonHive', id);
    const before = await stored('nonHive', id);

    expect((await patch('nonHive', id, { key: `late-${id}` })).status).toBe(409);
    expect((await patch('nonHive', id, { is_repeatable: !is_repeatable })).status).toBe(409);
    expect(await stored('nonHive', id)).toEqual(before);
    // Sending the stored values back changes nothing, so the label still gets through.
    expect(await patch('nonHive', id, { key: `free-${id}`, is_repeatable, label: 'Renamed' })).toMatchObject({ status: 200, body: { label: 'Renamed' } });
  });

  it('cannot be deleted', async () => {
    const id = await newStage('hive');
    await convert('hive', id);
    expect(await remove('hive', id)).toMatchObject({ status: 409, body: { error: { code: 'in_use' } } });
    expect(await stored('hive', id)).toBeDefined();
  });
});
