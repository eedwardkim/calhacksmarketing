import { readdirSync, readFileSync } from 'node:fs';
import * as constants from '@waggle/contracts/constants';
import { describe, expect, it, vi } from 'vitest';
import type { EdgeBindings } from './bindings';
import worker from './index';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

/** `wrangler dev` without a config file: the Worker runs, but has no bindings. */
const visit = (path: string, init?: RequestInit) => {
  const request = new Request(`https://go.example.invalid${path}`, init) as Parameters<typeof worker.fetch>[0];
  return worker.fetch(request, {} as EdgeBindings, { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext);
};

describe('edge worker without bindings', () => {
  it.each(['/', '/7K3QXMT', '/7K3QXMT?via=7K3QXMT'])('serves the branded 404 for %s and mints nothing', async (path) => {
    const response = await visit(path);
    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Location')).toBeNull();
    expect(response.headers.get('Set-Cookie')).toBeNull();
    expect(await response.text()).toContain('This link is not available');
  });

  it('answers HEAD without a body', async () => {
    const response = await visit('/7K3QXMT', { method: 'HEAD' });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('');
  });
});

describe('sources', () => {
  const modules = readdirSync(new URL('.', import.meta.url)).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'));

  it('import nothing that Workers do not have', () => {
    expect(modules.length).toBeGreaterThan(8);
    const imported = modules.flatMap((file) => [...read(`./${file}`).matchAll(/(?:from|import|require\()\s*['"]([^'"]+)['"]/g)].map((match) => match[1] ?? ''));
    const packages = new Set(imported.filter((name) => !name.startsWith('.')).map((name) => name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/')));
    expect([...packages].sort()).toEqual(['@waggle/contracts', '@waggle/traffic', 'uuid', 'zod']);
  });

  // apps/edge and packages/edge-client may not depend on each other, but a URL the one accepts must pass the other.
  it('check destination URLs exactly as the publisher does', () => {
    expect(read('./destination-url.ts')).toBe(read('../../../packages/edge-client/src/destination-url.ts'));
  });
});

describe('wrangler.toml.example', () => {
  const config = read('../wrangler.toml.example').replace(/^#.*$/gm, '');
  const consumer = (queue: string) => config.split(/^\[/m).find((section) => /queues\.consumers/.test(section) && section.includes(`queue = "${queue}"`)) ?? '';

  it('sets up the queues as the contract says', () => {
    const clicks = consumer('waggle-clicks');
    expect(clicks).toContain(`max_batch_size = ${constants.QUEUE_BATCH_MAX}\n`);
    expect(clicks).toContain(`max_batch_timeout = ${constants.QUEUE_BATCH_TIMEOUT_S}\n`);
    expect(clicks).toContain(`max_concurrency = ${constants.QUEUE_CONCURRENCY_MAX}\n`);
    expect(clicks).toContain(`max_retries = ${constants.QUEUE_MAX_RETRIES}\n`);
    expect(clicks).toContain('dead_letter_queue = "waggle-clicks-dlq"');
    expect(consumer('waggle-clicks-dlq')).toContain('max_batch_size = 100');
  });

  it('holds no secret', () => {
    expect(config).not.toMatch(/KEYS_JSON|BEARER|HMAC|[0-9a-f]{32}/);
  });
});
