import { betterAuth } from 'better-auth';
import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';
import { describe, expect, it } from 'vitest';
import { betterAuthBaseOptions } from './better-auth-options';

function compileOnlyDatabase(statements: string[]): Kysely<Record<string, never>> {
  return new Kysely({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
    log: (event) => {
      statements.push(event.query.sql);
    },
  });
}

describe('betterAuthBaseOptions', () => {
  it('sends every query to the auth schema and maps deletedAt to deleted_at', async () => {
    const statements: string[] = [];
    const base = betterAuthBaseOptions();
    const auth = betterAuth({
      ...base,
      database: { ...base.database, db: compileOnlyDatabase(statements) },
      secret: 'synthetic-test-value-'.repeat(3),
      baseURL: 'https://app.example.invalid',
    });
    const { adapter } = await auth.$context;

    await adapter.findOne({ model: 'user', where: [{ field: 'deletedAt', value: null }] });

    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain('from "auth"."user"');
    expect(statements[0]).toContain('"deleted_at" is null');
  });

  it('returns a fresh object, so one caller cannot alter the settings of another', () => {
    expect(betterAuthBaseOptions()).not.toBe(betterAuthBaseOptions());
    expect(betterAuthBaseOptions().database).not.toBe(betterAuthBaseOptions().database);
  });
});
