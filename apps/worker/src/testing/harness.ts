import { generateKeyPairSync, randomBytes } from 'node:crypto';
import type { EdgeBatchItem } from '@waggle/contracts/ingest';
import { parseWorkerEnv, type WorkerEnv } from '@waggle/contracts/env';
import { createAppWorkerPool, createDb, type Database } from '@waggle/db';
import { createErasureLedgerPort } from '@waggle/governance';
import { createS3LedgerStore } from '@waggle/governance/ledger-store';
import { createQuarantineStore } from '@waggle/governance/quarantine';
import { createR2ReplayNodePort } from '@waggle/governance/r2-replay';
import { createMemoryBucket, type MemoryBucket } from '@waggle/governance/testing/memory-bucket';
import { createIngestHarness, type GoldenTenant, type IngestHarness } from '@waggle/ingest/testing/harness';
import type { Kysely } from 'kysely';
import type pg from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { createWorkerContainer, type WorkerDeps } from '../container';
import { runOnce, type RunOnceOptions, type RunOnceResult } from '../run-once';

// Integration test support. No runtime module imports it.

const b64 = (base64url: string) => Buffer.from(base64url, 'base64url').toString('base64');
const HOST = '01940000-0000-7000-8003-0000000000aa';

export function syntheticWrapKey() {
  const jwk = generateKeyPairSync('x25519').privateKey.export({ format: 'jwk' }) as { x: string; d: string };
  return { priv_b64: b64(jwk.d), pub_b64: b64(jwk.x), valid_from: '2026-01-01T00:00:00Z', decrypt_until: null };
}

/** The complete environment, read through the real schema, with throwaway keys and unreachable stores. */
export function syntheticEnv(over: Record<string, string> = {}): Record<string, string> {
  const wrapKey = syntheticWrapKey();
  return {
    NODE_ENV: 'test',
    GIT_SHA: 'abcdef0',
    WORKER_DATABASE_URL: 'postgresql://db.example.invalid/waggle',
    VAULT_WRAP_PUBLIC_KEY_B64: wrapKey.pub_b64,
    VAULT_WRAP_PUBLIC_KID: '1',
    VAULT_WRAP_PRIVATE_KEYS_JSON: JSON.stringify({ active_kid: 1, keys: { 1: wrapKey } }),
    MESSAGE_HASH_KEY_B64: randomBytes(32).toString('base64'),
    ERASURE_LEDGER_KEYS_JSON: JSON.stringify({ active_kid: 1, keys: { 1: { key_b64: randomBytes(32).toString('base64'), valid_from: '2026-01-01T00:00:00Z', verify_until: null } } }),
    ERASURE_LEDGER_BACKEND: 'r2_s3',
    ERASURE_LEDGER_AUTH_MODE: 's3_keys',
    ERASURE_LEDGER_BUCKET: 'ledger',
    ERASURE_LEDGER_ENDPOINT: 'https://ledger.example.invalid',
    ERASURE_LEDGER_ACCESS_KEY_ID: 'synthetic',
    ERASURE_LEDGER_SECRET_ACCESS_KEY: 'synthetic',
    R2_DLQ_BUCKET: 'dlq',
    R2_DLQ_ENDPOINT: 'https://dlq.example.invalid',
    R2_DLQ_PREFIX: 'dlq/',
    R2_DLQ_ACCESS_KEY_ID: 'synthetic',
    R2_DLQ_SECRET_ACCESS_KEY: 'synthetic',
    ...over,
  };
}

export interface WorkerHarness extends IngestHarness {
  /** Runs as app_worker, like everything under test. */
  worker: Kysely<Database>;
  envSource: Record<string, string>;
  workerEnv: WorkerEnv;
  deps: WorkerDeps;
  dlq: MemoryBucket;
  ledger: MemoryBucket;
  /** A whole run with its own pool, as the container starts one. */
  runOnce: (options?: RunOnceOptions) => Promise<RunOnceResult>;
  /** The members of the container that would otherwise leave this process. */
  overrides: Partial<WorkerDeps>;
  jobs: () => Promise<{ task: string; key: string | null; payload: Record<string, unknown>; attempts: number; last_error: string | null; run_at: Date; is_locked: boolean }[]>;
}

export async function createWorkerHarness(templateDatabase: string, tenants: readonly GoldenTenant[]): Promise<WorkerHarness> {
  const ingest = await createIngestHarness(templateDatabase, tenants);
  const { orgId } = tenants[0]!;
  const [database] = await ingest.sql<{ name: string }>(orgId, 'select current_database() as name');
  const url = new URL(process.env.WORKER_DATABASE_URL ?? '');
  url.pathname = `/${database!.name}`;

  const envSource = syntheticEnv({ WORKER_DATABASE_URL: url.toString(), ERASURE_LEDGER_KEYS_JSON: JSON.stringify(ingest.env.ERASURE_LEDGER_KEYS_JSON) });
  const workerEnv = parseWorkerEnv(envSource);
  const worker = createDb(createAppWorkerPool({ connectionString: url.toString(), statementTimeoutMs: 60_000 }));
  const dlq = createMemoryBucket();
  const ledger = createMemoryBucket();
  const overrides: Partial<WorkerDeps> = {
    erasureLedger: createErasureLedgerPort({ env: workerEnv, store: createS3LedgerStore(ledger) }),
    quarantine: createQuarantineStore(dlq),
    replay: createR2ReplayNodePort({ db: worker, env: workerEnv, bucket: dlq }),
    outbound: async () => {
      throw new Error('this test must not reach the network');
    },
  };
  return {
    ...ingest,
    worker, envSource, workerEnv, dlq, ledger, overrides,
    deps: { ...createWorkerContainer(workerEnv, worker), ...overrides },
    runOnce: ({ overrides: more, ...options } = {}) => runOnce(workerEnv, { ...options, overrides: { ...overrides, ...more } }),
    jobs: () =>
      ingest.sql(orgId, `
        select t.identifier as task, j.key, j.payload, j.attempts::int, j.last_error, j.run_at, j.locked_at is not null as is_locked
        from graphile_worker._private_jobs j join graphile_worker._private_tasks t on t.id = j.task_id order by j.id`),
    close: async () => {
      await worker.destroy();
      await ingest.close();
    },
  };
}

/** Inserts one row as `migrator`. Every value has to be synthetic. */
export async function insertRow(h: Pick<IngestHarness, 'sql'>, orgId: string, table: string, row: Record<string, unknown>): Promise<Record<string, unknown>> {
  const columns = Object.keys(row);
  const [inserted] = await h.sql(orgId, `insert into ${table} (${columns.join(', ')}) values (${columns.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, Object.values(row));
  return inserted!;
}

/** A click as the edge puts it into a shard. */
export function edgeClick(tenant: GoldenTenant, over: Partial<Record<keyof EdgeBatchItem, unknown>> = {}): Record<string, unknown> {
  return {
    event_id: uuidv7(), org_id: tenant.orgId, program_id: tenant.programId, host_id: HOST, placement_ref_id: tenant.placementId, ref_code: tenant.refCode,
    click_id: randomBytes(6).toString('hex'), is_nurture: false, click_origin: 'edge_redirect', ref_integrity: 'signed_click', registry_status: 'verified',
    traffic_class: 'human', device_class: 'mobile', via_ref: null, carry: false, occurred_at: '2026-10-01T12:00:00Z', ...over,
  };
}

export function shardKey(writtenAt: Date, batchId = uuidv7()): string {
  return `dlq/${writtenAt.toISOString().slice(0, 16).replace(/[-T:]/g, '/')}/${batchId}.ndjson`;
}

/** The highest number of connections this role had to the database while `run` was going on. */
export async function peakConnections<T>(client: pg.Client, run: () => Promise<T>): Promise<{ result: T; peak: number }> {
  let peak = 0;
  let isDone = false;
  const watch = (async () => {
    while (!isDone) {
      const { rows } = await client.query<{ n: number }>(`select count(*)::int as n from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()`);
      peak = Math.max(peak, rows[0]?.n ?? 0);
      await new Promise((next) => setTimeout(next, 10));
    }
  })();
  try {
    return { result: await run(), peak };
  } finally {
    isDone = true;
    await watch;
  }
}
