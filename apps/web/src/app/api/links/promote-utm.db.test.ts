import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createHarness, type Harness, idOf, type TenantName, TENANTS } from '../programs/_shared/testing';
import { createLinkHandlers } from './handlers';
import { bindingsOf, EACH_TENANT, expectConsistent, history, linkBody, overlapping, snapshot, target } from './testing';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const MINUTE = 60_000;
const inMs = (ms: number) => new Date(Date.now() + ms).toISOString();
/** Every test promotes values of its own, because promoting the same ones twice is refused. */
const freshUtm = () => ({ utm_source: `source-${uuidv7()}`, utm_medium: 'post' });

const promote = (tenant: TenantName, overrides: Record<string, unknown>) =>
  call(createLinkHandlers(harness.deps).promoteUtm.POST, { caller: { tenant, role: 'marketer' }, body: linkBody(tenant, overrides) });

async function expectRefused(tenant: TenantName, overrides: Record<string, unknown>, status: number, code: string) {
  const before = await snapshot(harness, tenant);
  expect(await promote(tenant, overrides)).toMatchObject({ status, body: { error: { code } } });
  expect(await snapshot(harness, tenant)).toEqual(before);
}

/** A visit through a hand-built link, as ingest stores it. */
async function addUtmTouch(tenant: TenantName, utm: { source: string; medium: string }, arrivedAt: string) {
  const { org_id } = TENANTS[tenant];
  const [subjectId, touchId, programId] = [uuidv7(), uuidv7(), idOf(tenant, 'program')];
  await harness.sql(
    org_id,
    `insert into subject (org_id, id, identity_namespace, external_subject_id, hmac_key_version, first_seen_program_id) values ($1, $2, 'origin', $3, 1, $4)`,
    [org_id, subjectId, `v1_${subjectId}`, programId],
  );
  await harness.sql(
    org_id,
    `insert into touch (org_id, id, program_id, subject_id, touch_type, touch_class, click_origin, carried_by, ref_integrity, registry_status, is_nurture, utm_json, arrived_at, bound_at)
     values ($1, $2, $3, $4, 'utm_only', 'click', 'origin_arrival', 'url', 'utm_only', 'unverified', false, $5, $6, $6)`,
    [org_id, touchId, programId, subjectId, JSON.stringify(utm), arrivedAt],
  );
}

interface Rule extends Record<string, unknown> {
  placement_ref_id: string;
  effective_from: Date;
}
const rulesFor = (tenant: TenantName, utm: { utm_source: string }) =>
  harness.sql<Rule>(
    TENANTS[tenant].org_id,
    'select program_id, utm_source, utm_medium, placement_ref_id, created_by, effective_from from utm_match_rule where utm_source = $1',
    [utm.utm_source],
  );

describe.each(EACH_TENANT)('$tenant: promoting a UTM link', ({ tenant }) => {
  it('creates a complete link and a rule, and rewrites no touch and no link version', async () => {
    const utm = freshUtm();
    for (const ms of [-30 * 24 * 60 * MINUTE, -MINUTE, 0]) await addUtmTouch(tenant, { source: utm.utm_source, medium: utm.utm_medium }, inMs(ms));
    await addUtmTouch(tenant, { source: utm.utm_source, medium: 'other' }, inMs(-MINUTE));
    const before = await snapshot(harness, tenant);
    expect(before.touch.length).toBeGreaterThanOrEqual(4);

    const { status, body } = await promote(tenant, { ...utm, label: 'Forum thread' });
    expect(status).toBe(201);
    const after = await snapshot(harness, tenant);
    expect(after.touch).toEqual(before.touch);
    expect(after.link_version).toHaveLength(before.link_version.length + 1);
    expect(after.link_version.filter((row) => !row.includes(body.link.id))).toEqual(before.link_version);
    expect(after.placement_ref.filter((row) => !row.includes(body.link.id))).toEqual(before.placement_ref);

    expectConsistent(await history(harness, tenant, body.link.id), { length: 1, open: true });
    expect(await bindingsOf(harness, tenant, body.link.id)).toMatchObject([{ code: body.link.ref_code, status: 'active', version: 1 }]);
    expect(await rulesFor(tenant, utm)).toMatchObject([
      { ...utm, program_id: idOf(tenant, 'program'), placement_ref_id: body.link.id, created_by: idOf(tenant, 'auth.user') },
    ]);
    const covered = await harness.sql(
      TENANTS[tenant].org_id,
      `select t.id from touch t join utm_match_rule r on r.utm_source = t.utm_json->>'source' and r.utm_medium = t.utm_json->>'medium' where t.arrived_at >= r.effective_from`,
    );
    expect(covered).toEqual([]);
  });

  it('is refused the second time, however the values are written', async () => {
    const utm = freshUtm();
    expect((await promote(tenant, utm)).status).toBe(201);
    const again = { utm_source: ` ${utm.utm_source.toUpperCase()} `, utm_medium: 'Post' };
    await expectRefused(tenant, utm, 409, 'utm_already_promoted');
    await expectRefused(tenant, again, 409, 'utm_already_promoted');
    await expectRefused(tenant, { ...utm, effective_from: inMs(60 * MINUTE), label: 'Another label' }, 409, 'utm_already_promoted');
    expect((await promote(tenant, { ...utm, utm_medium: 'video' })).status).toBe(201);
  });

  it('succeeds once when two requests run at the same moment', async () => {
    const utm = freshUtm();
    const before = await snapshot(harness, tenant);
    const twice = [1, 2].map((n) => () => promote(tenant, { ...utm, label: `Click ${n}` }));
    const responses = await overlapping(harness, tenant, { table: 'source_bucket', id: idOf(tenant, 'source_bucket') }, twice);
    expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(await rulesFor(tenant, utm)).toHaveLength(1);
    expect((await snapshot(harness, tenant)).placement_ref).toHaveLength(before.placement_ref.length + 1);
  });
});

it('keeps the UTM values of two tenants apart', async () => {
  const utm = freshUtm();
  expect((await promote('hive', utm)).status).toBe(201);
  expect((await promote('nonHive', utm)).status).toBe(201);
  expect(await rulesFor('hive', utm)).toHaveLength(1);
  expect(await rulesFor('nonHive', utm)).toHaveLength(1);
});

describe('effective_from', () => {
  it('defaults to the moment the link begins to exist', async () => {
    const utm = freshUtm();
    const { body } = await promote('hive', utm);
    const [rows] = await harness.sql(
      TENANTS.hive.org_id,
      `select r.effective_from = v.effective_from as same, r.effective_from <= now() as started
       from utm_match_rule r join link_version v using (org_id, placement_ref_id) where r.id = $1`,
      [body.utm_match_rule.id],
    );
    expect(rows).toEqual({ same: true, started: true });
  });

  it('can be a moment in the future, with any offset', async () => {
    const utm = freshUtm();
    expect((await promote('hive', { ...utm, effective_from: '2099-03-01T02:00:00+02:00' })).status).toBe(201);
    expect((await rulesFor('hive', utm))[0]?.effective_from).toEqual(new Date('2099-03-01T00:00:00Z'));
  });

  it.each([60 * MINUTE, 6 * MINUTE])('is refused when it lies %i ms in the past', async (ms) => {
    await expectRefused('hive', { ...freshUtm(), effective_from: inMs(-ms) }, 422, 'effective_from_in_past');
  });

  // A client that asks for "now" is always a little late, or its clock is. V3 §2.2 only demands that nothing is backdated.
  it('starts now when it lies within the allowed clock skew, and the answer says so', async () => {
    const [utm, requested] = [freshUtm(), inMs(-MINUTE)];
    const { status, body } = await promote('hive', { ...utm, effective_from: requested });
    expect(status).toBe(201);
    expect(Date.parse(body.utm_match_rule.effective_from)).toBeGreaterThan(Date.parse(requested) + MINUTE / 2);
    expect((await rulesFor('hive', utm))[0]?.effective_from).toEqual(new Date(body.utm_match_rule.effective_from));
  });

  it('never starts a rule before its link exists', async () => {
    await promote('hive', { ...freshUtm(), effective_from: inMs(-MINUTE) });
    const early = await harness.sql(
      TENANTS.hive.org_id,
      'select r.id from utm_match_rule r join link_version v using (org_id, placement_ref_id) where v.version = 1 and r.effective_from < v.effective_from',
    );
    expect(early).toEqual([]);
  });

  it.each(['2099-03-01', '2099-03-01T00:00:00', 'tomorrow', null])('is refused without an exact moment: %j', async (effective_from) => {
    await expectRefused('hive', { ...freshUtm(), effective_from }, 400, 'invalid_request');
  });
});

describe('the same preconditions as for a new link', () => {
  it.each([
    ['a host', 'hive', { host_id: undefined }, 422, 'host_required'],
    ['a schedule', 'hive', { schedule_json: undefined }, 422, 'schedule_required'],
    ['an allowed path', 'hive', { schedule_json: { open: target('hive', '/admin') } }, 422, 'path_not_allowed'],
    ['arrival logging for direct', 'nonHive', { published_form: 'direct' }, 422, 'arrival_logging_unsupported'],
    ['arrival logging for both', 'nonHive', { published_form: 'both' }, 422, 'arrival_logging_unsupported'],
    ['no claim to be the default link', 'hive', { is_universal_default: true }, 400, 'invalid_request'],
    ['a source', 'hive', { utm_source: '  ' }, 400, 'invalid_request'],
    ['a medium', 'hive', { utm_medium: undefined }, 400, 'invalid_request'],
    ['a medium of at most 128 characters', 'hive', { utm_medium: 'm'.repeat(129) }, 400, 'invalid_request'],
    // Ingest refuses these on a touch, so the rule would never match, and it would outlive an erasure.
    ['a source that is not an address', 'hive', { utm_source: 'person@example.invalid' }, 400, 'invalid_request'],
    ['a source that is not an encoded address', 'hive', { utm_source: 'person%40example.invalid' }, 400, 'invalid_request'],
    ['a medium that is not an address', 'hive', { utm_medium: 'person@example.invalid' }, 400, 'invalid_request'],
    ['a medium that is not an encoded address', 'hive', { utm_medium: 'PERSON%40example.invalid' }, 400, 'invalid_request'],
    ['a source without control characters', 'hive', { utm_source: 'forum\n' }, 400, 'invalid_request'],
  ] as const)('%s', async (_, tenant, overrides, status, code) => {
    await expectRefused(tenant, { ...freshUtm(), ...overrides }, status, code);
  });

  it('an active connection that supports short links', async () => {
    const setStatus = (status: string) => harness.sql(TENANTS.nonHive.org_id, 'update connection set status = $1', [status]);
    await setStatus('disabled');
    await expectRefused('nonHive', freshUtm(), 422, 'edge_wrap_unsupported');
    await setStatus('active');
  });
});
