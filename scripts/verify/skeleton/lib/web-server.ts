import { type ChildProcess, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WORKER_ONLY_ENV_VARS } from '@waggle/contracts/env';

const WEB_DIR = fileURLToPath(new URL('../../../../apps/web/', import.meta.url));
const STARTUP_TIMEOUT_MS = 60_000;

/** Variables the web runtime must never receive: worker secrets plus every privileged database credential. */
const FORBIDDEN = [
  ...WORKER_ONLY_ENV_VARS,
  'TEST_DATABASE_URL', 'MIGRATOR_DATABASE_URL', 'WORKER_DATABASE_URL',
  'MIGRATOR_DB_PASSWORD', 'APP_WEB_DB_PASSWORD', 'APP_WORKER_DB_PASSWORD',
];

export function webEnvironment(overrides: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...overrides, NEXT_TELEMETRY_DISABLED: '1' };
  for (const name of FORBIDDEN) delete env[name];
  return env;
}

export interface WebServer {
  url: string;
  pid: number;
  /** Server-side errors since startup; a test only ever sees the bare 500. */
  errors: () => string;
  stop: () => Promise<void>;
}

/**
 * Starts the real app. SKELETON_WEB_MODE=start serves an existing production build instead of the dev
 * server, so the same assertions can cover both.
 */
export async function startWeb(overrides: Record<string, string>): Promise<WebServer> {
  const port = Number(process.env.WEB_PORT ?? 3000);
  const url = `http://127.0.0.1:${port}`;
  if (await isListening(url)) throw new Error(`port ${port} is already in use; set WEB_PORT to a free port`);

  const mode = process.env.SKELETON_WEB_MODE === 'start' ? 'start' : 'dev';
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', mode, '--hostname', '127.0.0.1', '--port', String(port)], {
    cwd: WEB_DIR,
    env: { ...webEnvironment(overrides), NODE_ENV: mode === 'start' ? 'production' : 'development' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true, // own process group, so stop() also reaches Next's worker processes
  });
  let output = '';
  const collect = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-16_000); };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);

  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`web server exited during startup:\n${output}`);
    const ready = await fetch(`${url}/api/health`).then((response) => response.status === 200, () => false);
    if (ready) return { url, pid: child.pid as number, errors: () => (output.includes('⨯') ? output.slice(output.indexOf('⨯')) : ''), stop: () => stop(child) };
    if (Date.now() > deadline) {
      await stop(child);
      throw new Error(`web server was not healthy after ${STARTUP_TIMEOUT_MS} ms:\n${output}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Names only: values are never read into a variable that could be logged. */
export function environmentNames(pid: number): string[] {
  return readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').filter(Boolean).map((entry) => entry.slice(0, entry.indexOf('=')));
}

export const forbiddenWebVariables: readonly string[] = FORBIDDEN;

const isListening = (url: string): Promise<boolean> => fetch(url).then(() => true, () => false);

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.pid === undefined) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  process.kill(-child.pid, 'SIGTERM');
  const forced = setTimeout(() => process.kill(-(child.pid as number), 'SIGKILL'), 5_000);
  await exited;
  clearTimeout(forced);
}
