import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createMemoryBucket } from '@waggle/governance/testing/memory-bucket';
import { ALL_CAPABILITIES, bind, forget, loadTenant, mintRef, stage, subjectId } from '@waggle/ingest/testing/harness';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createWorkerHarness, edgeClick, shardKey, type WorkerHarness } from './testing/harness';
import { serveS3 } from './testing/s3-server';

// The commands of the container and of the operator, exactly as deployed: a process of its own with nothing
// but its environment, a real database and stores that are only reachable over HTTP.

const demo = loadTenant('org_hive_demo');
const ledger = createMemoryBucket();
const dlq = createMemoryBucket();
let h: WorkerHarness;
let stores: Awaited<ReturnType<typeof serveS3>>;

beforeAll(async () => {
  h = await createWorkerHarness(inject('templateDatabase'), [demo]);
  await h.setManifest(demo, ALL_CAPABILITIES);
  stores = await serveS3({ ledger, dlq });
});
afterAll(async () => {
  stores.close();
  await h.close();
});

async function start(...args: string[]): Promise<{ code: number | null; line: Record<string, unknown>; output: string }> {
  const env = { ...h.envSource, NODE_ENV: 'production', ERASURE_LEDGER_ENDPOINT: stores.endpoint, R2_DLQ_ENDPOINT: stores.endpoint, PATH: process.env.PATH };
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts', ...args], { cwd: fileURLToPath(new URL('..', import.meta.url)), env: env as unknown as NodeJS.ProcessEnv });
  let stdout = '';
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => ((stdout += chunk.toString()), (output += chunk.toString())));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const code = await new Promise<number | null>((done) => child.on('close', done));
  const summary = stdout.split('\n').find((text) => text.startsWith('{"mode"'));
  return { code, output, line: summary ? (JSON.parse(summary) as Record<string, unknown>) : {} };
}

describe('the worker as a process', () => {
  it('works off an erasure and the dead letters in one run, and repeats both for an operator', async () => {
    expect(await h.reasons(demo, [bind(1, mintRef(h.env, demo)), stage(1, demo.text('program_stage', 'key', 2)), bind(2, mintRef(h.env, demo)), forget(1, 'erased')])).toEqual(['ok', 'ok', 'ok', 'ok']);
    expect((await h.jobs()).map((job) => job.task)).toContain('erasure.process');
    const now = new Date();
    const written = shardKey(new Date(now.getTime() - 3_600_000));
    dlq.put(written, `${JSON.stringify(edgeClick(demo, { occurred_at: now.toISOString() }))}\n`);

    const run = await start();
    expect([run.code, run.line]).toEqual([0, expect.objectContaining({ mode: 'run-once', failed: 0 })]);
    expect((await h.sql(demo.orgId, 'select external_subject_id from subject')).map((row) => row.external_subject_id)).toEqual([subjectId(2)]);
    expect(ledger.keys()).toEqual([expect.stringMatching(new RegExp(`^erasure/${demo.orgId}/\\d{4}/\\d{2}/\\d{2}/\\d{8}T\\d{9}Z_[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.json$`))]);
    expect(await h.sql(demo.orgId, `select status, processed_count from r2_replay_object`)).toEqual([{ status: 'completed', processed_count: 1 }]);
    expect(await h.sql(demo.orgId, `select 1 from event where event_type = 'arrival'`)).toHaveLength(1);

    const erasures = await start('erasure.replay', '--since', '2026-01-01T00:00:00Z');
    expect([erasures.code, erasures.line]).toEqual([0, expect.objectContaining({ mode: 'erasure.replay', status: 'complete' })]);
    const backfill = await start('edge.r2_replay', '--prefix', `${written.split('/').slice(0, 5).join('/')}/`);
    expect([backfill.code, backfill.line]).toEqual([0, expect.objectContaining({ mode: 'edge.r2_replay', status: 'complete', pending: 0 })]);

    for (const { output } of [run, erasures, backfill]) {
      expect(output).not.toContain(subjectId(1));
      for (const name of ['WORKER_DATABASE_URL', 'VAULT_WRAP_PRIVATE_KEYS_JSON', 'MESSAGE_HASH_KEY_B64', 'ERASURE_LEDGER_KEYS_JSON']) expect(output).not.toContain(h.envSource[name]);
    }
  }, 60_000);
});
