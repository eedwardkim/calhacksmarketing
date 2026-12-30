import { parseArgs } from 'node:util';
import { parseWorkerEnv, type WorkerEnv } from '@waggle/contracts/env';
import { dlqFolder } from '@waggle/governance';
import { errorClassOf } from '../report';
import { runOnce, type RunOnceOptions, withWorkerSession } from '../run-once';
import { type ErasureReplaySummary, replayErasures } from '../tasks/erasure-replay';
import { replayDeadLetters, type ReplaySummary } from '../tasks/r2-replay';

export const EXIT = { ok: 0, failed: 1, usage: 2, incomplete: 3, busy: 4 } as const;

const USAGE = `Usage: main.ts [run-once]
       main.ts erasure.replay [--since <ISO 8601 UTC>]
       main.ts edge.r2_replay --prefix dlq/YYYY/MM/DD/HH/ [--prefix ...]

Exit codes: 0 complete, 1 failed, 2 wrong arguments, 3 incomplete (run it again), 4 another run is still active`;

/** Long enough for an ordinary short run to end, and with the time budget still inside ACA_JOB_TIMEOUT_S. */
const OPERATOR_WAIT_MS = 30_000;
const HOUR_PREFIX = /^(.+)\/\d{4}\/(?:0[1-9]|1[0-2])\/(?:0[1-9]|[12]\d|3[01])\/(?:[01]\d|2[0-3])\/$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

export type CliOptions = Pick<RunOnceOptions, 'overrides' | 'budgetMs'> & { waitMs?: number };

type Command = { mode: 'run-once' } | { mode: 'erasure.replay'; since?: string } | { mode: 'edge.r2_replay'; prefixes: string[] };

/** Prints exactly one line of JSON for an operator command, without any personal data, and returns the exit code. */
export async function main(argv: readonly string[], source: Readonly<Record<string, string | undefined>>, options: CliOptions = {}): Promise<number> {
  let env: WorkerEnv;
  let command: Command | null;
  try {
    env = parseWorkerEnv(source);
    command = parseCommand(argv, dlqFolder(env.R2_DLQ_PREFIX));
  } catch (error) {
    // Lists the names of the variables that are missing or malformed, never their values.
    console.error(error instanceof Error && error.name === 'EnvValidationError' ? error.message : `[worker] ${errorClassOf(error)}`);
    return EXIT.usage;
  }
  if (!command) {
    console.error(USAGE);
    return EXIT.usage;
  }
  try {
    return await run(command, env, options);
  } catch (error) {
    console.error(`[worker] ALERT ${command.mode} failed: ${errorClassOf(error)}`);
    return EXIT.failed;
  }
}

async function run(command: Command, env: WorkerEnv, options: CliOptions): Promise<number> {
  if (command.mode === 'run-once') {
    const result = await runOnce(env, options);
    console.log(JSON.stringify({ mode: command.mode, ...result }));
    return EXIT.ok; // failed jobs are retried by the queue, and a skipped run is a normal outcome
  }
  const summary = await withWorkerSession<ErasureReplaySummary | ReplaySummary>(env, { waitMs: OPERATOR_WAIT_MS, ...options }, ({ deps, signal }) =>
    command.mode === 'erasure.replay'
      ? replayErasures(deps, { ...(command.since === undefined ? {} : { since: command.since }), signal })
      : replayDeadLetters(deps, { prefixes: command.prefixes, signal }),
  );
  if (!summary) {
    console.log(JSON.stringify({ mode: command.mode, status: 'busy' }));
    return EXIT.busy;
  }
  console.log(JSON.stringify({ mode: command.mode, ...summary }));
  return summary.status === 'complete' ? EXIT.ok : EXIT.incomplete;
}

/** Null for anything but one of the documented forms: a mistyped command must not start something else. */
export function parseCommand(argv: readonly string[], folder: string): Command | null {
  const [mode = 'run-once', ...args] = argv;
  let values: { since?: string | undefined; prefix?: string[] | undefined };
  try {
    ({ values } = parseArgs({ args, options: { since: { type: 'string' }, prefix: { type: 'string', multiple: true } } }));
  } catch {
    return null;
  }
  const { since, prefix } = values;
  if (mode === 'run-once') return args.length === 0 ? { mode } : null;
  if (mode === 'erasure.replay') {
    if (prefix || (since !== undefined && (!ISO_UTC.test(since) || Number.isNaN(Date.parse(since))))) return null;
    return since === undefined ? { mode } : { mode, since };
  }
  if (mode === 'edge.r2_replay') {
    if (since !== undefined || !prefix?.every((entry) => HOUR_PREFIX.exec(entry)?.[1] === folder)) return null;
    return { mode, prefixes: prefix };
  }
  return null;
}
