import { randomBytes } from 'node:crypto';
import pg from 'pg';

/**
 * Throwaway databases for integration tests.
 *
 * TEST_DATABASE_URL (cluster admin) is used here and only here, to create and drop databases. Every
 * assertion runs through the same unprivileged roles that production uses.
 */
export interface ScratchDatabase {
  name: string;
  migratorUrl: string;
  appWebUrl: string;
  appWorkerUrl: string;
  drop: () => Promise<void>;
}

const REQUIRED = ['TEST_DATABASE_URL', 'MIGRATOR_DATABASE_URL', 'DATABASE_URL', 'WORKER_DATABASE_URL'] as const;

function requiredUrl(name: (typeof REQUIRED)[number]): string {
  const value = process.env[name];
  if (!value) throw new Error(`integration tests need ${REQUIRED.join(', ')}; ${name} is not set`);
  return value;
}

function onDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

async function asAdmin(statement: string): Promise<void> {
  const client = new pg.Client({ connectionString: onDatabase(requiredUrl('TEST_DATABASE_URL'), 'postgres') });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

/** `template` must have no open connections; cloning a migrated template takes well under a second. */
export async function createScratchDatabase(template?: string): Promise<ScratchDatabase> {
  const lane = (process.env.LANE_ID ?? 'local').toLowerCase().replace(/[^a-z0-9]/g, '');
  const name = `waggle_scratch_${lane}_${randomBytes(5).toString('hex')}`;
  const id = pg.escapeIdentifier(name);
  await asAdmin(`create database ${id} owner migrator${template ? ` template ${pg.escapeIdentifier(template)}` : ''}`);
  return {
    name,
    migratorUrl: onDatabase(requiredUrl('MIGRATOR_DATABASE_URL'), name),
    appWebUrl: onDatabase(requiredUrl('DATABASE_URL'), name),
    appWorkerUrl: onDatabase(requiredUrl('WORKER_DATABASE_URL'), name),
    drop: () => asAdmin(`drop database if exists ${id} with (force)`),
  };
}
