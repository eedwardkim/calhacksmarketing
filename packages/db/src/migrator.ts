import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorkerUtils } from 'graphile-worker';
import pg from 'pg';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));

/** Arbitrary constant; serializes concurrent runners against one database. */
const ADVISORY_LOCK_KEY = 7_201_126_001;
const MIGRATION_FILE = /^(\d{4})_[a-z0-9_]+\.sql$/;

export interface MigrateOptions {
  /** Must authenticate as `migrator`. */
  connectionString: string;
  dir?: string;
  log?: (message: string) => void;
}

export interface MigrateResult {
  applied: string[];
  skipped: string[];
}

export class MigrationError extends Error {
  override name = 'MigrationError';
}

/**
 * Applies every migration file that is not recorded yet, in ascending numeric order (V3 §9.2).
 *
 * Parallel lanes own separate number ranges and merge in any order, so 0020 may arrive after 0030 was
 * applied. A high-water mark would skip it; comparing the full set of filenames does not.
 */
export async function migrate(options: MigrateOptions): Promise<MigrateResult> {
  const log = options.log ?? (() => {});
  const files = await listMigrations(options.dir ?? MIGRATIONS_DIR);

  await migrateGraphileWorker(options.connectionString);

  const client = new pg.Client({ connectionString: options.connectionString, application_name: 'waggle-migrate' });
  await client.connect();
  try {
    await client.query(`select pg_advisory_lock(${ADVISORY_LOCK_KEY})`);
    await client.query(`set time zone 'UTC'`);
    await grantGraphileWorkerAccess(client);
    await client.query(`
      create table if not exists public.schema_migrations (
        filename text primary key,
        sha256 text not null,
        applied_at timestamptz not null default now()
      )`);

    const recorded = await client.query<{ filename: string; sha256: string }>(
      'select filename, sha256 from public.schema_migrations',
    );
    const appliedChecksums = new Map(recorded.rows.map((row) => [row.filename, row.sha256]));

    // Verify everything before changing anything.
    for (const file of files) {
      const checksum = appliedChecksums.get(file.filename);
      if (checksum !== undefined && checksum !== file.sha256) {
        throw new MigrationError(`${file.filename} was edited after it was applied; add a new migration instead`);
      }
    }
    const known = new Set(files.map((file) => file.filename));
    for (const filename of appliedChecksums.keys()) {
      if (!known.has(filename)) log(`note: ${filename} is applied but not present in this checkout`);
    }

    const result: MigrateResult = { applied: [], skipped: [] };
    for (const file of files) {
      if (appliedChecksums.has(file.filename)) {
        result.skipped.push(file.filename);
        continue;
      }
      await applyFile(client, file);
      result.applied.push(file.filename);
      log(`applied ${file.filename}`);
    }
    return result;
  } finally {
    await client.end(); // also releases the session-level advisory lock
  }
}

interface MigrationFile {
  filename: string;
  sql: string;
  sha256: string;
}

async function listMigrations(dir: string): Promise<MigrationFile[]> {
  const names = (await readdir(dir)).filter((name) => name.endsWith('.sql'));
  const invalid = names.filter((name) => !MIGRATION_FILE.test(name));
  if (invalid.length > 0) {
    throw new MigrationError(`migration files must be named NNNN_snake_case.sql: ${invalid.join(', ')}`);
  }
  names.sort((a, b) => Number(a.slice(0, 4)) - Number(b.slice(0, 4)) || (a < b ? -1 : 1));
  return Promise.all(
    names.map(async (filename) => {
      const content = await readFile(join(dir, filename), 'utf8');
      return { filename, sql: content, sha256: createHash('sha256').update(content).digest('hex') };
    }),
  );
}

async function applyFile(client: pg.Client, file: MigrationFile): Promise<void> {
  await client.query('begin');
  try {
    await client.query(file.sql);
    await client.query('insert into public.schema_migrations (filename, sha256) values ($1, $2)', [file.filename, file.sha256]);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw new MigrationError(`${file.filename} failed: ${describePgError(error)}`, { cause: error });
  }
}

function describePgError(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  const { code, position } = error as Error & { code?: string; position?: string };
  return [error.message, code && `SQLSTATE ${code}`, position && `at character ${position}`].filter(Boolean).join(', ');
}

/** Uses its own single connection and finishes before ours opens, so migrator never exceeds one (V3 §10). */
async function migrateGraphileWorker(connectionString: string): Promise<void> {
  const utils = await makeWorkerUtils({ connectionString, maxPoolSize: 1 });
  try {
    await utils.migrate();
  } finally {
    await utils.release();
  }
}

/**
 * Lets app_worker run jobs and nobody else touch them. Repeated on every run because an upgraded
 * graphile-worker may add tables.
 *
 * graphile-worker enables row level security on its private tables without defining a policy. A
 * non-owner without BYPASSRLS would therefore see zero jobs despite holding every grant, so each of
 * those tables also needs an explicit app_worker policy.
 */
async function grantGraphileWorkerAccess(client: pg.Client): Promise<void> {
  await client.query(`
    do $$
    declare
      t record;
    begin
      revoke all on schema graphile_worker from public;
      revoke all on all functions in schema graphile_worker from public;
      grant usage on schema graphile_worker to app_worker;
      grant usage on all sequences in schema graphile_worker to app_worker;
      grant select, insert, update, delete on all tables in schema graphile_worker to app_worker;
      grant execute on all functions in schema graphile_worker to app_worker;

      for t in
        select c.oid, c.relname from pg_class c
        where c.relnamespace = 'graphile_worker'::regnamespace and c.relkind in ('r', 'p') and c.relrowsecurity
          and not exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polname = 'app_worker_all')
      loop
        execute format(
          'create policy app_worker_all on graphile_worker.%I for all to app_worker using (true) with check (true)',
          t.relname);
      end loop;
    end
    $$`);
}
