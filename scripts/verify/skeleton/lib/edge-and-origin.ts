import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { type EdgeBatchItem, EdgeBatchItemSchema, EdgeBindingKvValueSchema, EdgeHostKvValueSchema, kvBindingKey, kvHostKey, kvProgramStateKey, ProgramStateKvValueSchema } from '@waggle/contracts/dtos';
import type { Database } from '@waggle/db';
import { build } from 'esbuild';
import { type Kysely, sql } from 'kysely';
import { convertV4MiniflareOptions, Miniflare, Response as MiniflareResponse } from 'miniflare';

export interface RunningServer {
  port: number;
  close: () => Promise<void>;
}

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<RunningServer> {
  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

/** Records every request, so a test can prove which paths a visitor really passed through. */
export async function startOrigin(): Promise<RunningServer & { visits: string[] }> {
  const visits: string[] = [];
  const server = await listen((req, res) => {
    visits.push(req.url ?? '');
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>Landing</title>');
  });
  return { ...server, visits };
}

/** Builds the edge KV content from the resolvers, as app_web, with no tenant context. */
export async function publishToKv(web: Kysely<Database>, hostname: string, code: string, destinationUrl: string): Promise<Map<string, unknown>> {
  const { rows: hosts } = await sql<{ host_id: string; org_id: string | null; status: string }>`select * from list_edge_host_bindings(${hostname})`.execute(web);
  const host = hosts[0];
  if (!host) throw new Error('host is not registered');
  const { rows: bindings } = await sql<{ org_id: string; program_id: string; placement_ref_id: string; ref_code: string; is_nurture: boolean; status: string; version: number; schedule_json: object }>`
    select * from resolve_short_binding(${host.host_id}, ${code})`.execute(web);
  const binding = bindings[0];
  if (!binding) throw new Error('binding is not registered');
  return new Map<string, unknown>([
    [kvHostKey(hostname), EdgeHostKvValueSchema.parse({ v: 1, ...host })],
    [kvBindingKey(host.host_id, code), EdgeBindingKvValueSchema.parse({
      v: binding.version, org_id: binding.org_id, program_id: binding.program_id, placement_ref_id: binding.placement_ref_id,
      ref_code: binding.ref_code, is_nurture: binding.is_nurture, status: binding.status, retired_at: null, fallback_url: null,
      schedule: Object.fromEntries(Object.keys(binding.schedule_json).map((state) => [state, { destination_url: destinationUrl }])),
    })],
    [kvProgramStateKey(binding.program_id), ProgramStateKvValueSchema.parse({ v: 1, state: 'open', fallback_url: null, updated_at: new Date().toISOString() })],
  ]);
}

/** Runs edge-worker.ts in workerd with real KV and Queue bindings; `queue` receives what the consumer was handed. */
export async function startEdge(options: { kv: Map<string, unknown>; key: Uint8Array; kid: number }): Promise<RunningServer & { queue: EdgeBatchItem[] }> {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./edge-worker.ts', import.meta.url))], bundle: true, write: false, format: 'esm', target: 'es2022', conditions: ['workerd', 'worker', 'browser'],
  });
  const queue: EdgeBatchItem[] = [];
  const miniflare = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: bundle.outputFiles[0]?.text ?? '', compatibilityDate: '2026-12-01', // no nodejs_compat on purpose: the codec must not need it
    cf: false, // otherwise miniflare downloads request metadata from Cloudflare
    host: '127.0.0.1', port: 0,
    bindings: { REF_KEY_HEX: Buffer.from(options.key).toString('hex'), REF_KID: String(options.kid) },
    kvNamespaces: ['LINKS'],
    queueProducers: { EVENTS: 'edge-events' },
    queueConsumers: { 'edge-events': { maxBatchSize: 1, maxBatchTimeout: 0 } },
    serviceBindings: {
      SINK: async (request: { json: () => Promise<unknown> }) => {
        queue.push(EdgeBatchItemSchema.parse(await request.json()));
        return new MiniflareResponse(null, { status: 204 });
      },
    },
  }));
  const url = await miniflare.ready;
  const links = await miniflare.getKVNamespace('LINKS');
  for (const [key, value] of options.kv) await links.put(key, JSON.stringify(value));
  return { port: Number(url.port), close: () => miniflare.dispose(), queue };
}
