import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { migrate, MIGRATIONS_DIR } from './migrator';
import { createScratchDatabase, type ScratchDatabase } from './testing/scratch';

let scratch: ScratchDatabase;
let dir: string;
beforeEach(async () => {
  scratch = await createScratchDatabase(inject('templateDatabase'));
  dir = await mkdtemp(join(tmpdir(), 'waggle-migrations-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  await scratch.drop();
});

const write = (name: string, sql: string) => writeFile(join(dir, name), sql);
const run = () => migrate({ connectionString: scratch.migratorUrl, dir });
async function query<T extends pg.QueryResultRow>(sql: string): Promise<T[]> {
  const client = new pg.Client({ connectionString: scratch.migratorUrl });
  await client.connect();
  try {
    return (await client.query<T>(sql)).rows;
  } finally {
    await client.end();
  }
}

describe('migration runner', () => {
  it('is idempotent on the real migrations', async () => {
    // Read from disk, so a lane that adds its own file does not have to edit this test.
    const files = (await readdir(MIGRATIONS_DIR)).sort();
    expect(files.slice(0, 2)).toEqual(['0001_b0_core.sql', '0002_b0_hardening.sql']);
    expect(await migrate({ connectionString: scratch.migratorUrl })).toEqual({ applied: [], skipped: files });
  });

  it('applies 0020 after 0030 was already applied, and each file exactly once', async () => {
    await write('0030_later_lane.sql', 'create table t30 (id int);');
    expect((await run()).applied).toEqual(['0030_later_lane.sql']);

    await write('0020_earlier_lane.sql', 'create table t20 (id int);');
    await write('0040_next_lane.sql', 'create table t40 (id int);');
    expect(await run()).toEqual({ applied: ['0020_earlier_lane.sql', '0040_next_lane.sql'], skipped: ['0030_later_lane.sql'] });
    expect((await run()).applied).toEqual([]);

    const rows = await query<{ filename: string }>(`select filename from schema_migrations where filename not in ('0001_b0_core.sql', '0002_b0_hardening.sql') and filename like '%_lane.sql' order by applied_at, filename`);
    expect(rows.map((row) => row.filename)).toEqual(['0030_later_lane.sql', '0020_earlier_lane.sql', '0040_next_lane.sql']);
  });

  it('refuses a file edited after it was applied, before applying anything else', async () => {
    await write('0030_a.sql', 'create table a (id int);');
    await run();
    await write('0030_a.sql', 'create table a (id bigint);');
    await write('0031_b.sql', 'create table b (id int);');
    await expect(run()).rejects.toThrow(/0030_a\.sql was edited after it was applied/);
    expect(await query(`select 1 from pg_tables where tablename = 'b'`)).toEqual([]);
  });

  it('rolls back a failing file completely and records nothing', async () => {
    await write('0030_broken.sql', 'create table half_done (id int); select 1 / 0;');
    await expect(run()).rejects.toThrow(/0030_broken\.sql failed: .*22012/);
    expect(await query(`select 1 from pg_tables where tablename = 'half_done'`)).toEqual([]);
    expect(await query(`select 1 from schema_migrations where filename = '0030_broken.sql'`)).toEqual([]);
  });

  it('serializes concurrent runners', async () => {
    await write('0030_once.sql', 'create table once (id int);');
    const results = await Promise.all([run(), run()]);
    expect(results.map((result) => result.applied.length).sort()).toEqual([0, 1]);
  });

  it('rejects badly named files instead of silently ignoring them', async () => {
    await write('30-oops.sql', 'select 1;');
    await expect(run()).rejects.toThrow(/NNNN_snake_case/);
  });
});
