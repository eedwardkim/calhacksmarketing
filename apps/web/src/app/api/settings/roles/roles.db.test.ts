import type { Role } from '@waggle/contracts/enums';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { orgRoute } from './_lib/org-request';
import { createRouteHarness, type RouteHarness, send } from './_lib/route-harness';
import { deleteRole, getRoles, postRole, RoleChangeSchema, RoleListSchema } from './handlers';

let h: RouteHarness;
let owner: { userId: string; cookie: string };
let target: string;
beforeAll(async () => {
  h = await createRouteHarness(inject('templateDatabase'));
  owner = await signIn('owner');
});
afterAll(() => h?.close());
beforeEach(async () => {
  await h.setReviewWindow(h.a, false);
  target = await h.createUser();
});

const GET = orgRoute(() => h.deps, getRoles);
const POST = orgRoute(() => h.deps, postRole);
const DELETE = orgRoute(() => h.deps, deleteRole);

async function signIn(role: Role, secondsAgo = 0): Promise<{ userId: string; cookie: string }> {
  const userId = await h.createUser();
  await h.setRoles(h.a, userId, { member: role });
  return { userId, cookie: await h.cookieFor(userId, secondsAgo) };
}
const assign = (cookie: string, body: Record<string, unknown>) => send(POST, { cookie, body: { user_id: target, ...body } });
const remove = (cookie: string, userId: string, query = {}) => send(DELETE, { cookie, method: 'DELETE', params: { userId }, query });
const code = (response: { status: number; body: { error?: { code: string } } | null }) => `${response.status} ${response.body?.error?.code ?? 'ok'}`;

describe('/api/settings/roles', () => {
  it('assigns, changes, lists and removes membership and program roles, and audits each step', async () => {
    const created = await assign(owner.cookie, { role: 'marketer' });
    expect(created.status).toBe(200);
    expect(RoleChangeSchema.parse(created.body)).toEqual({ assignment: { user_id: target, program_id: null, role: 'marketer', can_export_contacts: false }, warning: null });
    expect(code(await assign(owner.cookie, { role: 'outreach', can_export_contacts: true, program_id: h.a.programId }))).toBe('200 ok');
    expect(code(await assign(owner.cookie, { role: 'analyst' }))).toBe('200 ok');

    const all = RoleListSchema.parse((await send(GET, { cookie: owner.cookie })).body).items.filter((item) => item.user_id === target);
    expect(all).toEqual([
      { user_id: target, program_id: null, role: 'analyst', can_export_contacts: false },
      { user_id: target, program_id: h.a.programId, role: 'outreach', can_export_contacts: true },
    ]);
    const scoped = await send(GET, { cookie: owner.cookie, query: { program_id: h.a.programId } });
    expect(RoleListSchema.parse(scoped.body).items.every((item) => item.program_id === h.a.programId)).toBe(true);

    expect((await remove(owner.cookie, target, { program_id: h.a.programId })).status).toBe(204);
    expect((await remove(owner.cookie, target)).status).toBe(204);
    expect(code(await remove(owner.cookie, target))).toBe('404 not_found');

    const trail = (await h.auditOf(h.a)).filter((row) => row.target_id === target);
    expect(trail.map((row) => [row.action, row.target_type, row.metadata_json.previous_role, row.metadata_json.role])).toEqual([
      ['role.changed', 'membership', null, 'marketer'],
      ['role.changed', 'program_role_grant', null, 'outreach'],
      ['role.changed', 'membership', 'marketer', 'analyst'],
      ['role.changed', 'program_role_grant', 'outreach', null],
      ['role.changed', 'membership', 'analyst', null],
    ]);
  });

  it('needs a sign-in within five minutes and never believes the client about it', async () => {
    const stale = await signIn('owner', 301);
    for (const extra of [{}, { stepUp: true }, { step_up: true, auth_time: Math.floor(Date.now() / 1000) }]) {
      expect(code(await assign(stale.cookie, { role: 'analyst', ...extra }))).toBe('403 step_up_required');
    }
    expect(code(await send(POST, { cookie: stale.cookie, body: { user_id: target, role: 'analyst' }, headers: { 'x-step-up': 'true' }, query: { stepUp: 'true' } }))).toBe('403 step_up_required');
    expect(code(await remove(stale.cookie, target))).toBe('403 step_up_required');
    expect((await send(GET, { cookie: stale.cookie })).status).toBe(200);
    expect(code(await assign((await signIn('owner', 290)).cookie, { role: 'analyst' }))).toBe('200 ok');
  });

  it('warns about a conflict while the window is closed and blocks it while open', async () => {
    expect(code(await assign(owner.cookie, { role: 'reviewer' }))).toBe('200 ok');
    const conflicting = await assign(owner.cookie, { role: 'outreach', program_id: h.a.programId });
    expect(conflicting.body.warning).toBe('reviewer_outreach_conflict');
    expect((await remove(owner.cookie, target, { program_id: h.a.programId })).status).toBe(204);

    await h.setReviewWindow(h.a, true);
    const blocked = await assign(owner.cookie, { role: 'outreach', program_id: h.a.programId });
    expect(code(blocked)).toBe('409 review_window_conflict');
    for (const internal of ['23514', 'enforce_', 'membership', target, h.a.programId]) expect(JSON.stringify(blocked.body)).not.toContain(internal);
    expect((await h.auditOf(h.a)).at(-1)).toMatchObject({ action: 'role.denied', target_id: target, reason: 'review_window_conflict' });
    expect((await remove(owner.cookie, target)).status).toBe(204);
  });

  it('refuses the export flag on anything but outreach', async () => {
    for (const role of ['reviewer', 'owner', 'marketer']) expect(code(await assign(owner.cookie, { role, can_export_contacts: true }))).toBe('422 invalid_request');
  });

  it('lets an admin manage everyone except owners', async () => {
    const admin = await signIn('admin');
    expect(code(await assign(admin.cookie, { role: 'outreach' }))).toBe('200 ok');
    expect(code(await assign(admin.cookie, { role: 'owner' }))).toBe('403 owner_required');
    expect(code(await send(POST, { cookie: admin.cookie, body: { user_id: admin.userId, role: 'owner' } }))).toBe('403 owner_required');
    expect(code(await send(POST, { cookie: admin.cookie, body: { user_id: owner.userId, role: 'analyst' } }))).toBe('403 owner_required');
    expect(code(await remove(admin.cookie, owner.userId))).toBe('403 owner_required');
  });

  it('keeps the last owner, also when two owners leave at the same moment', async () => {
    const lone = await h.createUser();
    const partner = await h.createUser();
    await h.setRoles(h.b, lone, { member: 'owner' });
    const cookies = [await h.cookieFor(lone), await h.cookieFor(partner)];
    expect(code(await remove(cookies[0] as string, lone))).toBe('409 last_owner');
    expect(code(await send(POST, { cookie: cookies[0], body: { user_id: lone, role: 'admin' } }))).toBe('409 last_owner');
    await h.setRoles(h.b, partner, { member: 'owner' });
    const results = await Promise.all([remove(cookies[0] as string, lone), remove(cookies[1] as string, partner)]);
    expect(results.map(code).sort()).toEqual(['204 ok', '409 last_owner']);
  });

  it('limits a program admin to that program', async () => {
    const userId = await h.createUser();
    await h.setRoles(h.a, userId, { grant: 'admin' });
    const cookie = await h.cookieFor(userId);
    const inOrg = { cookie, query: { org_id: h.a.orgId } };
    expect((await send(GET, inOrg)).status).toBe(403);
    expect((await send(GET, { cookie, query: { org_id: h.a.orgId, program_id: h.a.programId } })).status).toBe(200);
    expect((await send(POST, { ...inOrg, body: { user_id: target, role: 'analyst', program_id: h.a.programId } })).status).toBe(200);
    expect((await send(POST, { ...inOrg, body: { user_id: target, role: 'analyst' } })).status).toBe(403);
  });

  it('reveals nothing about other tenants or unknown users', async () => {
    expect(code(await assign(owner.cookie, { role: 'analyst', program_id: h.b.programId }))).toBe('403 forbidden');
    expect((await send(GET, { cookie: owner.cookie, query: { org_id: h.b.orgId } })).status).toBe(403);
    expect(code(await send(POST, { cookie: owner.cookie, body: { user_id: crypto.randomUUID(), role: 'analyst' } }))).toBe('422 unknown_user');
    await h.migrator.query('update auth."user" set deleted_at = now() where id = $1', [target]);
    expect(code(await assign(owner.cookie, { role: 'analyst' }))).toBe('422 unknown_user');
    for (const role of ['analyst', 'marketer', 'outreach', 'reviewer', 'volunteer', 'partner'] as const) {
      const { cookie } = await signIn(role);
      expect([(await send(GET, { cookie })).status, (await assign(cookie, { role: 'analyst' })).status]).toEqual([403, 403]);
    }
  });
});
