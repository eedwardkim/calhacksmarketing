import type { WebEnv } from '@waggle/contracts';
import type { Database } from '@waggle/db';
import { betterAuth } from 'better-auth';
import type { Kysely } from 'kysely';
import { betterAuthBaseOptions } from './better-auth-options';

export interface SessionAuthDeps {
  /** The app_web pool, shared with Better Auth (V3 §5.1). */
  db: Kysely<Database>;
  env: Pick<WebEnv, 'BETTER_AUTH_SECRET' | 'BETTER_AUTH_URL' | 'GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET'>;
}

function buildSessionAuth({ db, env }: SessionAuthDeps) {
  const base = betterAuthBaseOptions();
  return betterAuth({
    ...base,
    database: { ...base.database, db },
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    // Better Auth switches both checks off by itself when NODE_ENV is "test". They stay on everywhere.
    advanced: { ...base.advanced, disableOriginCheck: false, disableCSRFCheck: false },
    socialProviders: { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } },
    account: { encryptOAuthTokens: true },
    // Every request reads the session row, so a revoked session or a deleted user is locked out at once.
    session: { cookieCache: { enabled: false } },
    databaseHooks: {
      session: { create: { before: async (session) => !(await isDeletedUser(db, session.userId)) } },
      // Users are only ever soft-deleted: audit and approval rows refer to them (V3 §5.1).
      user: { delete: { before: async () => false } },
    },
    logger: {
      level: 'error',
      // Arguments are dropped because driver errors quote row values such as an email address.
      log: (level, message) => console.error(`[auth] ${level}: ${message.replace(/\S+@\S+/g, '[redacted]')}`),
    },
  });
}

export type SessionAuth = ReturnType<typeof buildSessionAuth>;

const instances = new WeakMap<Kysely<Database>, SessionAuth>();

/** One Better Auth instance per pool: the guard and the /api/auth route must agree on every setting. */
export function getSessionAuth(deps: SessionAuthDeps): SessionAuth {
  let auth = instances.get(deps.db);
  if (!auth) {
    auth = buildSessionAuth(deps);
    instances.set(deps.db, auth);
  }
  return auth;
}

async function isDeletedUser(db: Kysely<Database>, userId: string): Promise<boolean> {
  const user = await db.selectFrom('auth.user').select('deleted_at').where('id', '=', userId).executeTakeFirst();
  return !user || user.deleted_at !== null;
}

const BASE_PATH = '/api/auth';

/**
 * What the dashboard needs and nothing else. Better Auth also serves profile, password, account-linking
 * and token endpoints; an allowlist keeps those closed, including any that a later version adds.
 */
const ALLOWED: ReadonlySet<string> = new Set([
  'GET /get-session',
  'POST /sign-in/social',
  'GET /callback/google',
  'POST /sign-out',
  'POST /revoke-sessions',
  'POST /revoke-other-sessions',
  'GET /error',
]);

/** Handler for /api/auth/[...all]. */
export async function handleAuthRequest(deps: SessionAuthDeps, request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  const path = pathname.startsWith(`${BASE_PATH}/`) ? pathname.slice(BASE_PATH.length) : '';
  if (!ALLOWED.has(`${request.method} ${path}`)) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  return getSessionAuth(deps).handler(request);
}
