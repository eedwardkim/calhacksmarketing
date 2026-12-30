import { makeSignature } from 'better-auth/crypto';
import { getSessionAuth, type SessionAuthDeps } from '../session';

/**
 * Signs a synthetic user in without Google. For tests only: it writes a real session row and returns the
 * Cookie header a browser would send. `signedInAt` sets the auth_time that step-up checks look at.
 */
export async function createTestSession(deps: SessionAuthDeps, userId: string, signedInAt: Date = new Date()): Promise<string> {
  const { internalAdapter, authCookies } = await getSessionAuth(deps).$context;
  const session = await internalAdapter.createSession(userId, false, { createdAt: signedInAt });
  if (!session) throw new Error('the session was refused');
  const signature = await makeSignature(session.token, deps.env.BETTER_AUTH_SECRET);
  return `${authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${signature}`)}`;
}
