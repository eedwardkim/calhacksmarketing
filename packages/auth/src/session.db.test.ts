import type { AuthGuardPort } from '@waggle/contracts';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createAuthGuardPort } from './guard';
import { getSessionAuth, handleAuthRequest } from './session';
import { type AuthHarness, createAuthHarness } from './testing/harness';
import { createTestSession } from './testing/session';

let h: AuthHarness;
let guard: AuthGuardPort;
beforeAll(async () => {
  h = await createAuthHarness(inject('templateDatabase'));
  guard = createAuthGuardPort(h);
});
afterAll(() => h?.close());

const APP = 'https://app.example.invalid';
const request = (cookie?: string, headers: Record<string, string> = {}) => new Request(`${APP}/api/audit`, { headers: { ...(cookie && { cookie }), ...headers } });
const call = (method: string, path: string, init: RequestInit = {}) => handleAuthRequest(h, new Request(`${APP}/api/auth${path}`, { method, ...init }));
const secondsAgo = (seconds: number) => new Date(Date.now() - seconds * 1000);

describe('requireSession', () => {
  it('returns the user and the time of sign-in from the session row', async () => {
    const userId = await h.createUser();
    const signedInAt = secondsAgo(1234);
    const cookie = await createTestSession(h, userId, signedInAt);
    expect(await guard.requireSession(request(cookie))).toEqual({ userId, authTimeUnix: Math.floor(signedInAt.getTime() / 1000) });
  });

  it('ignores activity: updatedAt never makes a sign-in look fresh', async () => {
    const userId = await h.createUser();
    const cookie = await createTestSession(h, userId, secondsAgo(301));
    await h.migrator.query('update auth.session set "updatedAt" = now() where "userId" = $1', [userId]);
    const { authTimeUnix } = await guard.requireSession(request(cookie, { 'x-auth-time': String(Math.floor(Date.now() / 1000)) }));
    expect(() => guard.assertStepUp(authTimeUnix, 300, Math.floor(Date.now() / 1000))).toThrow(expect.objectContaining({ code: 'step_up_required', status: 403 }));
    expect(() => guard.assertStepUp(authTimeUnix, 900, Math.floor(Date.now() / 1000))).not.toThrow();
  });

  it('leaves the session row alone, so the cookie and the row cannot drift apart', async () => {
    const userId = await h.createUser();
    const cookie = await createTestSession(h, userId);
    // Old enough that Better Auth would normally extend it.
    await h.migrator.query(`update auth.session set "expiresAt" = now() + interval '1 day' where "userId" = $1`, [userId]);
    const before = await h.migrator.query('select * from auth.session where "userId" = $1', [userId]);
    await guard.requireSession(request(cookie));
    expect((await h.migrator.query('select * from auth.session where "userId" = $1', [userId])).rows).toEqual(before.rows);
  });

  it('rejects a missing, forged, revoked or expired session with 401', async () => {
    const userId = await h.createUser();
    const cookie = await createTestSession(h, userId);
    const unauthorized = expect.objectContaining({ code: 'unauthorized', status: 401 });
    await expect(guard.requireSession(request())).rejects.toThrow(unauthorized);
    await expect(guard.requireSession(request(`${cookie.slice(0, -12)}AAAAAAAA%3D`))).rejects.toThrow(unauthorized);
    await expect(guard.requireSession(request(undefined, { authorization: 'Bearer x', 'x-user-id': userId }))).rejects.toThrow(unauthorized);
    await h.migrator.query(`update auth.session set "expiresAt" = now() - interval '1 second' where "userId" = $1`, [userId]);
    await expect(guard.requireSession(request(cookie))).rejects.toThrow(unauthorized);
    const second = await createTestSession(h, userId);
    await h.migrator.query('delete from auth.session where "userId" = $1', [userId]);
    await expect(guard.requireSession(request(second))).rejects.toThrow(unauthorized);
  });

  it('locks a soft-deleted user out at once and refuses a new session', async () => {
    const userId = await h.createUser();
    const cookie = await createTestSession(h, userId);
    await h.migrator.query('update auth."user" set deleted_at = now() where id = $1', [userId]);
    await expect(guard.requireSession(request(cookie))).rejects.toThrow(expect.objectContaining({ code: 'unauthorized' }));
    await expect(createTestSession(h, userId)).rejects.toThrow('refused');
  });

  it('never hard-deletes a user through Better Auth', async () => {
    const userId = await h.createUser();
    const { internalAdapter } = await getSessionAuth(h).$context;
    await internalAdapter.deleteUser(userId);
    expect((await h.migrator.query('select 1 from auth."user" where id = $1', [userId])).rowCount).toBe(1);
  });
});

describe('/api/auth handler', () => {
  it('serves the session, starts Google sign-in and signs out', async () => {
    const userId = await h.createUser();
    const cookie = await createTestSession(h, userId);
    const session = await call('GET', '/get-session', { headers: { cookie } });
    expect(session.status).toBe(200);
    expect(await session.json()).toMatchObject({ user: { id: userId } });

    const signIn = await call('POST', '/sign-in/social', {
      headers: { 'content-type': 'application/json', origin: APP },
      body: JSON.stringify({ provider: 'google', callbackURL: '/settings' }),
    });
    expect(signIn.status).toBe(200);
    const { url } = (await signIn.json()) as { url: string };
    expect(new URL(url).searchParams.get('redirect_uri')).toBe(`${APP}/api/auth/callback/google`);

    expect((await call('POST', '/sign-out', { headers: { cookie, origin: APP } })).status).toBe(200);
    await expect(guard.requireSession(request(cookie))).rejects.toThrow(expect.objectContaining({ status: 401 }));
  });

  it('refuses a foreign origin and a redirect to a foreign site', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const post = (origin: string, callbackURL: string) =>
      call('POST', '/sign-in/social', { headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ provider: 'google', callbackURL }) });
    expect((await post(APP, '/settings')).status).toBe(200);
    expect((await post(APP, 'https://other.example.invalid/')).status).toBe(403);
    const userId = await h.createUser();
    const cookie = await createTestSession(h, userId);
    expect((await call('POST', '/sign-out', { headers: { cookie, origin: 'https://other.example.invalid' } })).status).toBe(403);
    expect((await guard.requireSession(request(cookie))).userId).toBe(userId);
    log.mockRestore();
  });

  it.each([
    ['POST', '/sign-up/email'], ['POST', '/sign-in/email'], ['POST', '/update-user'], ['POST', '/delete-user'], ['POST', '/change-email'],
    ['GET', '/list-sessions'], ['POST', '/get-access-token'], ['POST', '/link-social'], ['DELETE', '/get-session'], ['GET', '/../audit'], ['GET', ''],
  ])('does not expose %s %s', async (method, path) => {
    const userId = await h.createUser();
    const cookie = await createTestSession(h, userId);
    const response = await call(method, path, { headers: { cookie, origin: APP, 'content-type': 'application/json' }, ...(method === 'POST' && { body: '{}' }) });
    expect(response.status).toBe(404);
  });
});
