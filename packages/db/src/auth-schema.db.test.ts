import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { PostgresDialect } from 'kysely';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createAppWebPool, createMigratorPool } from './pools';
import { createScratchDatabase, type ScratchDatabase } from './testing/scratch';

let scratch: ScratchDatabase;
let web: pg.Pool;
let migrator: pg.Pool;
beforeAll(async () => {
  scratch = await createScratchDatabase(inject('templateDatabase'));
  web = createAppWebPool({ connectionString: scratch.appWebUrl, max: 2 });
  migrator = createMigratorPool({ connectionString: scratch.migratorUrl });
});
afterAll(async () => {
  await Promise.all([web?.end(), migrator?.end()]);
  await scratch?.drop();
});

const options = (pool: pg.Pool) =>
  ({
    baseURL: 'https://app.example.invalid',
    secret: 'synthetic-test-value-'.repeat(3),
    telemetry: { enabled: false },
    advanced: { database: { generateId: 'uuid' } },
    database: { dialect: new PostgresDialect({ pool }), type: 'postgres', schemaName: 'auth' },
    user: { additionalFields: { deletedAt: { type: 'date', required: false, input: false, fieldName: 'deleted_at' } } },
  }) satisfies BetterAuthOptions;

describe('auth schema', () => {
  it('matches what the installed better-auth version expects, with nothing to create or add', async () => {
    const { toBeCreated, toBeAdded } = await getMigrations(options(migrator));
    expect({ toBeCreated, toBeAdded }).toEqual({ toBeCreated: [], toBeAdded: [] });
  });

  it('works for better-auth over the app_web pool, including database-generated UUIDs', async () => {
    const { internalAdapter } = await betterAuth(options(web)).$context;
    const user = await internalAdapter.createUser(
      { name: 'Synthetic User', email: 'synthetic.user@example.invalid', emailVerified: true },
      { method: 'email-password' },
    );
    expect(user.id).toMatch(/^[0-9a-f-]{36}$/);
    const session = await internalAdapter.createSession(user.id, false);
    const found = await internalAdapter.findSession(session.token);
    expect(found?.user).toMatchObject({ email: 'synthetic.user@example.invalid', deletedAt: null });
  });
});
