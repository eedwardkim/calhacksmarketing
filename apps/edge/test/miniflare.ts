import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare, Response as MiniflareResponse } from 'miniflare';
import { edgeKeyrings } from './fixtures';

export const BEARER = 'synthetic-bearer';
export const HMAC_SECRET = 'synthetic-hmac-secret';

export interface PushRequest {
  url: string;
  headers: Headers;
  body: Uint8Array;
}
export type FakeCore = (push: PushRequest) => { status: number; body?: unknown };

/** Bundles for workerd without nodejs_compat: any import of a Node module fails the build or the start. */
async function bundle(entry: string): Promise<string> {
  const result = await build({
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))], bundle: true, write: false, format: 'esm', target: 'es2022', conditions: ['workerd', 'worker', 'browser'],
  });
  return result.outputFiles[0]?.text ?? '';
}

/**
 * Both Workers in one workerd, with real KV, queues and R2. Only the batch wait and the retry limit differ
 * from wrangler.toml.example, because the first wait alone is 30 seconds.
 */
export async function startEdge(core: FakeCore, limits: { maxRetries: number }): Promise<Miniflare> {
  const [redirect, dlq] = await Promise.all([bundle('./miniflare-entry.ts'), bundle('../src/dlq-worker.ts')]);
  const shared = { modules: true, compatibilityDate: '2026-12-01', r2Buckets: { DLQ_SHARDS: 'example-click-dlq' } };
  return new Miniflare(convertV4MiniflareOptions({
    cf: false, // otherwise miniflare downloads request metadata from Cloudflare
    host: '127.0.0.1',
    port: 0,
    workers: [
      {
        ...shared,
        name: 'waggle-edge',
        script: redirect,
        bindings: {
          CORE_INGEST_BASE_URL: 'https://app.example.invalid', EDGE_INGEST_BEARER_TOKEN: BEARER, EDGE_INGEST_HMAC_SECRET: HMAC_SECRET, CLICK_REF_EDGE_KEYS_JSON: edgeKeyrings(),
          R2_DLQ_PREFIX: 'dlq/',
        },
        kvNamespaces: ['LINKS'],
        queueProducers: { CLICKS: 'waggle-clicks' },
        queueConsumers: { 'waggle-clicks': { maxBatchSize: 100, maxBatchTimeout: 1, maxRetries: limits.maxRetries, deadLetterQueue: 'waggle-clicks-dlq' } },
        outboundService: async (request: { url: string; headers: Iterable<[string, string]>; arrayBuffer: () => Promise<ArrayBuffer> }) => {
          const { status, body } = core({ url: request.url, headers: new Headers([...request.headers]), body: new Uint8Array(await request.arrayBuffer()) });
          return new MiniflareResponse(body === undefined ? null : JSON.stringify(body), { status });
        },
      },
      {
        ...shared,
        name: 'waggle-edge-dlq',
        script: dlq,
        bindings: { R2_DLQ_PREFIX: 'dlq/' },
        queueConsumers: { 'waggle-clicks-dlq': { maxBatchSize: 100, maxBatchTimeout: 1 } },
      },
    ],
  }));
}
