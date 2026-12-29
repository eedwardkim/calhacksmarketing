import { createUnimplementedPort, type AuthGuardPort, type RateLimitPort, type WebEnv } from '@waggle/contracts';
import type { Database } from '@waggle/db';
import type { Kysely } from 'kysely';

export { betterAuthBaseOptions, type BetterAuthBaseOptions } from './better-auth-options';

export interface AuthGuardPortDeps {
  /** The app_web pool, shared with Better Auth (V3 §5.1). */
  db: Kysely<Database>;
  env: Pick<WebEnv, 'BETTER_AUTH_SECRET' | 'BETTER_AUTH_URL' | 'GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET'>;
}

export function createAuthGuardPort(_deps: AuthGuardPortDeps): AuthGuardPort {
  return createUnimplementedPort<AuthGuardPort>('AuthGuardPort', 'L1');
}

export interface RateLimitPortDeps {
  db: Kysely<Database>;
}

export function createRateLimitPort(_deps: RateLimitPortDeps): RateLimitPort {
  return createUnimplementedPort<RateLimitPort>('RateLimitPort', 'L1');
}
