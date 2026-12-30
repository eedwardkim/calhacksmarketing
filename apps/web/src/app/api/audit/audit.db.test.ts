import { withTenantTx } from '@waggle/db';
import { recordAudit } from '@waggle/auth';
import { AuditListDtoSchema } from '@waggle/contracts/dtos';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { orgRoute } from '../settings/roles/_lib/org-request';
import { createRouteHarness, type RouteHarness, send } from '../settings/roles/_lib/route-harness';
import { getAudit } from './handlers';

let h: RouteHarness;
beforeAll(async () => { h = await createRouteHarness(inject('templateDatabase')); });
afterAll(() => h?.close());
const GET = orgRoute(() => h.deps, getAudit);

async function signIn(role: Parameters<RouteHarness['setRoles']>[2]): Promise<{ userId: string; cookie: string }> {
  const userId = await h.createUser();
  await h.setRoles(h.a, userId, role);
  return { userId, cookie: await h.cookieFor(userId) };
}

describe('GET /api/audit', () => {
  it('pages through the feed and finds the only organization of the user by itself', async () => {
    for (let i = 0; i < 5; i += 1) {
      await withTenantTx(h.db, h.a.orgId, (trx) => recordAudit(trx, { orgId: h.a.orgId, actor: { type: 'system' }, action: 'cycle.sealed', targetType: 'program', targetId: `t${i}` }));
    }
    const { cookie } = await signIn({ member: 'analyst' });
    const first = await send(GET, { cookie, query: { limit: '3' } });
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-store');
    const page = AuditListDtoSchema.parse(first.body);
    const second = await send(GET, { cookie, query: { limit: '3', cursor: page.next_cursor ?? '', org_id: h.a.orgId } });
    expect([...page.items, ...second.body.items].map((item) => item.target_id)).toEqual(['t4', 't3', 't2', 't1', 't0']);
    expect(second.body.next_cursor).toBeNull();
  });

  it.each(['marketer', 'outreach', 'reviewer', 'volunteer', 'partner'] as const)('denies %s and records the denial', async (role) => {
    const { userId, cookie } = await signIn({ member: role });
    expect(await send(GET, { cookie })).toMatchObject({ status: 403, body: { error: { code: 'forbidden' } } });
    expect((await h.auditOf(h.a)).at(-1)).toMatchObject({ action: 'role.denied', actor_user_id: userId });
  });

  it('denies a role granted on one program, another tenant and an anonymous caller', async () => {
    const { cookie } = await signIn({ grant: 'owner' });
    expect((await send(GET, { cookie })).status).toBe(403);
    expect((await send(GET, { cookie, query: { org_id: h.a.orgId } })).status).toBe(403);
    const member = await signIn({ member: 'owner' });
    expect((await send(GET, { cookie: member.cookie, query: { org_id: h.b.orgId } })).status).toBe(403);
    expect((await send(GET)).status).toBe(401);
  });

  it('answers bad input with 4xx and asks which organization is meant', async () => {
    const { userId, cookie } = await signIn({ member: 'admin' });
    expect((await send(GET, { cookie, query: { limit: '0' } })).status).toBe(422);
    expect((await send(GET, { cookie, query: { limit: '101' } })).status).toBe(422);
    const rolledOver = Buffer.from(`2026-02-31T00:00:00.000000Z|${userId}`).toString('base64url');
    for (const cursor of ['nope', rolledOver]) {
      expect(await send(GET, { cookie, query: { cursor } })).toMatchObject({ status: 400, body: { error: { code: 'invalid_cursor' } } });
    }
    expect((await send(GET, { cookie, query: { org_id: 'nope' } })).status).toBe(400);
    await h.setRoles(h.a, userId, { member: 'admin' });
    await h.migrator.query('begin');
    await h.migrator.query(`select set_config('app.org_id', $1, true)`, [h.b.orgId]);
    await h.migrator.query(`insert into membership (org_id, user_id, role) values ($1, $2, 'analyst')`, [h.b.orgId, userId]);
    await h.migrator.query('commit');
    expect(await send(GET, { cookie })).toMatchObject({ status: 400, body: { error: { code: 'org_required' } } });
  });

  it('is rate limited per user with Retry-After', async () => {
    const { userId, cookie } = await signIn({ member: 'owner' });
    // Fill this window and the next, so that the test cannot straddle a boundary.
    await h.migrator.query('begin');
    await h.migrator.query(`select set_config('app.org_id', $1, true)`, [h.a.orgId]);
    await h.migrator.query(
      `insert into rate_limit_bucket (org_id, bucket_key, window_start, count, expires_at)
       select $1, $2, date_trunc('minute', now()) + n * interval '1 minute', 60, now() + interval '5 minutes' from generate_series(0, 1) n`, [h.a.orgId, `audit.list:${userId}`]);
    await h.migrator.query('commit');
    const limited = await send(GET, { cookie });
    expect(limited).toMatchObject({ status: 429, body: { error: { code: 'rate_limited' } } });
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});
