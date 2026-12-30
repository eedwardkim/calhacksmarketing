import { AuthGuardError } from '@waggle/contracts/errors';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bodyOf, CONNECTION, createIncompleteHarness, type IncompleteHarness, ORG, OTHER_ORG, OTHER_PROGRAM, PROGRAM, type RouteName, SIBLING_PROGRAM,
} from './testing';

// Who gets contact data, and in which order the refusals come (V3 §4.3, §5.2).

const ROUTES: RouteName[] = ['list', 'export', 'reminders'];
let h: IncompleteHarness;
let outreach: string;
beforeAll(async () => {
  h = await createIncompleteHarness({ people: 5 });
  outreach = await h.createUser({ member: 'outreach' });
  await h.sql(ORG, 'update membership set can_export_contacts = true where user_id = $1', [outreach]);
});
afterAll(() => h?.close());
beforeEach(async () => {
  h.outbound.length = 0;
  // One person causes more denials in this file than the log takes in a minute.
  await h.sql(ORG, `delete from rate_limit_bucket where bucket_key like 'audit-denial:%'`);
});

const PRIVATE = { 'cache-control': 'no-store', pragma: 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
const expectRefusal = (answer: Awaited<ReturnType<IncompleteHarness['call']>>, status: number, code: string) => {
  expect({ status: answer.status, code: answer.json?.error?.code }).toEqual({ status, code });
  expect(Object.fromEntries(answer.headers)).toMatchObject(PRIVATE);
  expect(h.outbound).toHaveLength(0);
};

describe.each(ROUTES)('%s', (route) => {
  it('refuses another site, and anything but JSON, before it looks at the session', async () => {
    const requireSession = vi.fn(async () => { throw new AuthGuardError('unauthorized', 'x'); });
    const deps = { authGuard: { ...h.deps.authGuard, requireSession } };
    expectRefusal(await h.call(route, null, bodyOf(route), { headers: { 'sec-fetch-site': 'cross-site' }, deps }), 403, 'cross_site_request');
    expectRefusal(await h.call(route, null, bodyOf(route), { headers: { origin: 'https://evil.example.invalid' }, deps }), 403, 'cross_site_request');
    expectRefusal(await h.call(route, null, bodyOf(route), { headers: { 'content-type': 'text/plain' }, deps }), 415, 'unsupported_media_type');
    expectRefusal(await h.call(route, null, bodyOf(route, { utm_source: 'x' }), { deps }), 400, 'forbidden_filter');
    expectRefusal(await h.call(route, null, bodyOf(route, { extra: 1 }), { deps }), 400, 'invalid_request');
    expect(requireSession).not.toHaveBeenCalled();
  });

  it('needs a session', async () => {
    expectRefusal(await h.call(route, null), 401, 'unauthorized');
  });

  it.each(['owner', 'admin', 'marketer', 'analyst', 'reviewer', 'volunteer', 'partner'] as const)('refuses %s, who has no outreach role', async (member) => {
    expectRefusal(await h.call(route, await h.createUser({ member })), 403, 'forbidden');
  });

  it('refuses someone who holds outreach and reviewer through different tables', async () => {
    const user = await h.createUser({ member: 'outreach', grant: 'reviewer' });
    expectRefusal(await h.call(route, user), 403, 'forbidden');
    // The database refuses to open a review window while anybody holds both.
    await h.sql(ORG, 'delete from program_role_grant where user_id = $1', [user]);
  });

  it('gives a program that does not exist the same answer as one without a role', async () => {
    const [stranger, unknown] = [await h.createUser({}), uuidv7()];
    const answers = await Promise.all([h.call(route, stranger), h.call(route, outreach, bodyOf(route, { program_id: unknown }))]);
    for (const answer of answers) expectRefusal(answer, 403, 'forbidden');
    expect(answers[0]?.text).toBe(answers[1]?.text);
  });

  describe('while the review window is open', () => {
    beforeAll(() => h.sql(ORG, 'update program set review_window_active = true where id = $1', [PROGRAM]));
    afterAll(() => h.sql(ORG, 'update program set review_window_active = false where id = $1', [PROGRAM]));

    it.each(['owner', 'admin', 'outreach', 'reviewer', 'marketer', 'analyst', 'volunteer', 'partner'] as const)('refuses %s', async (member) => {
      expectRefusal(await h.call(route, await h.createUser({ member })), 403, 'review_window_active');
    });

    it('says so before it mentions the origin binding or a new sign-in', async () => {
      const deps = { env: { ...h.env, INCOMPLETE_ALLOWED_ORG_ID: undefined, INCOMPLETE_ALLOWED_CONNECTION_ID: undefined } };
      expectRefusal(await h.call(route, outreach, bodyOf(route), { deps, signedInSecondsAgo: 9_999 }), 403, 'review_window_active');
    });
  });

  describe('without an approved origin connection', () => {
    const unbound = async (answer: Promise<Awaited<ReturnType<IncompleteHarness['call']>>>, orgId: string, reason: string) => {
      const before = (await h.audits(orgId)).length;
      const result = await answer;
      expectRefusal(result, 403, 'incomplete_origin_unbound');
      expect(result.json.error.message).toBe('This feature is not enabled for this program.');
      const [entry, ...more] = (await h.audits(orgId)).slice(before);
      expect(entry).toMatchObject({ action: 'incomplete.access_denied', reason, metadata_json: {} });
      expect(more).toEqual([]);
    };

    it('refuses when the operator has bound nothing', async () => {
      const deps = { env: { ...h.env, INCOMPLETE_ALLOWED_ORG_ID: undefined, INCOMPLETE_ALLOWED_CONNECTION_ID: undefined } };
      // An old sign-in as well: nobody is sent to sign in again for something that cannot work.
      await unbound(h.call(route, outreach, bodyOf(route), { deps, signedInSecondsAgo: 9_999 }), ORG, 'origin_binding_unset');
    });

    it('refuses another organization that declares the capability itself', async () => {
      await selfDeclare(OTHER_ORG, OTHER_PROGRAM);
      const user = await h.createUser({ tenant: 'nonHive', grant: 'outreach', programId: OTHER_PROGRAM, canExport: true });
      await unbound(h.call(route, user, bodyOf(route, { program_id: OTHER_PROGRAM }), { orgId: OTHER_ORG }), OTHER_ORG, 'origin_binding_denied');
    });

    it('refuses a second connection of the bound organization that declares the capability itself', async () => {
      const second = await selfDeclare(ORG, SIBLING_PROGRAM);
      await unbound(h.call(route, outreach, bodyOf(route, { program_id: SIBLING_PROGRAM })), ORG, 'origin_binding_denied');
      // Nor does naming that connection help the program of the first one.
      const deps = { env: { ...h.env, INCOMPLETE_ALLOWED_CONNECTION_ID: second } };
      await unbound(h.call(route, outreach, bodyOf(route), { deps }), ORG, 'origin_binding_denied');
    });

    it('refuses a sibling program of the bound connection', async () => {
      await unbound(h.call(route, outreach, bodyOf(route, { program_id: SIBLING_PROGRAM })), ORG, 'origin_binding_denied');
    });

    describe('when the bound connection itself does not qualify', () => {
      afterEach(() => h.sql(ORG, `update connection set status = 'active', program_id = $2, capability_manifest_json = $3 where id = $1`, [CONNECTION, PROGRAM, manifest]));
      let manifest: unknown;
      beforeAll(async () => {
        manifest = (await h.sql<{ m: unknown }>(ORG, 'select capability_manifest_json as m from connection where id = $1', [CONNECTION]))[0]?.m;
      });

      it.each([
        ['is disabled', `status = 'disabled'`],
        ['is pending', `status = 'pending'`],
        ['belongs to the whole organization', 'program_id = null'],
        ['does not declare the lookup', `capability_manifest_json = capability_manifest_json || '{"supports_incomplete_pii_lookup": false}'`],
        ['has an incomplete manifest', `capability_manifest_json = '{"supports_incomplete_pii_lookup": true, "supports_origin_reminders": true}'`],
      ])('refuses one that %s', async (_name, change) => {
        await h.sql(ORG, `update connection set ${change} where id = $1`, [CONNECTION]);
        await unbound(h.call(route, outreach), ORG, 'origin_binding_denied');
      });
    });
  });
});

/** A connection that any admin of the organization could create. */
async function selfDeclare(orgId: string, programId: string): Promise<string> {
  const id = uuidv7();
  await h.sql(
    orgId,
    `insert into connection (org_id, id, program_id, connector_type, display_name, status, capability_manifest_json)
     values ($1, $2, $3, 'custom-origin', 'Synthetic origin', 'active', $4)`,
    [orgId, id, programId, {
      supports_arrival_logging: true, supports_edge_wrap: true, supports_first_party_cookie: false, supports_login_state_carry: false,
      supports_multi_touch: true, supports_stage_progress: true, supports_incomplete_pii_lookup: true, supports_origin_reminders: true,
      supports_self_report: false, supports_decision_blindness: true, supports_opt_out: false, supports_erasure_webhook: false,
      supports_repeat_conversions: true, audience_age_policy: 'adult_18_plus', data_provenance_class: 'origin_measured', required_retention_rules: [],
    }],
  );
  return id;
}

it('refuses reminders, but not the list, when the connection has no reminders', async () => {
  await h.sql(ORG, `update connection set capability_manifest_json = capability_manifest_json || '{"supports_origin_reminders": false}' where id = $1`, [CONNECTION]);
  expectRefusal(await h.call('reminders', outreach), 403, 'incomplete_origin_unbound');
  expect((await h.call('list', outreach)).status).toBe(200);
  await h.sql(ORG, `update connection set capability_manifest_json = capability_manifest_json || '{"supports_origin_reminders": true}' where id = $1`, [CONNECTION]);
});

it('stops writing denials to the append-only log after 30 in a minute', async () => {
  const user = await h.createUser({ member: 'outreach' });
  const body = bodyOf('list', { program_id: SIBLING_PROGRAM });
  for (let i = 0; i < 33; i += 1) expect((await h.call('list', user, body)).status).toBe(403);
  const written = (await h.audits()).filter((entry) => entry.actor_user_id === user);
  // A minute may end during the loop, and the next one starts a new count.
  expect(written.length).toBeGreaterThanOrEqual(30);
  expect(written.length).toBeLessThanOrEqual(33);
});

describe('step-up', () => {
  it.each([['export', 890, 910], ['reminders', 290, 310]] as const)('%s accepts a sign-in %i s ago and refuses one %i s ago', async (route, fresh, stale) => {
    expectRefusal(await h.call(route, outreach, bodyOf(route), { signedInSecondsAgo: stale }), 403, 'step_up_required');
    expect((await h.call(route, outreach, bodyOf(route), { signedInSecondsAgo: fresh })).status).toBe(200);
  });

  it('is not needed to look at the list', async () => {
    expect((await h.call('list', outreach, bodyOf('list'), { signedInSecondsAgo: 9_999 })).status).toBe(200);
  });
});

it('needs can_export_contacts on the outreach role itself for an export', async () => {
  const [plain, granted] = [await h.createUser({ grant: 'outreach' }), await h.createUser({ grant: 'outreach', canExport: true })];
  expect((await h.call('list', plain)).status).toBe(200);
  h.outbound.length = 0;
  expectRefusal(await h.call('export', plain), 403, 'forbidden');
  expect((await h.call('export', granted)).status).toBe(200);
});
