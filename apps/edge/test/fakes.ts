import type { EdgeBatchItem } from '@waggle/contracts/ingest';
import type { RedirectBindings } from '../src/bindings';
import { edgeKeyrings } from './fixtures';

export interface FakeBucket {
  objects: Map<string, string>;
  bucket: R2Bucket;
}

/** Knows the one conditional put the worker uses: create only. The Miniflare tests check the real one. */
export function fakeBucket(): FakeBucket {
  const objects = new Map<string, string>();
  const put = async (key: string, body: string, options?: { onlyIf?: { etagDoesNotMatch?: string } }) => {
    if (options?.onlyIf?.etagDoesNotMatch === '*' && objects.has(key)) return null;
    objects.set(key, body);
    return { key };
  };
  return { objects, bucket: { put } as unknown as R2Bucket };
}

/** The bindings of the redirect worker, and what it did with them. */
export function fakeRedirectEnv(entries: Map<string, string>) {
  const reads: string[] = [];
  const events: EdgeBatchItem[] = [];
  const shards = fakeBucket();
  const pending: Promise<unknown>[] = [];
  const env: RedirectBindings = {
    LINKS: { get: async (key: string) => (reads.push(key), entries.get(key) ?? null) } as unknown as KVNamespace,
    CLICKS: { send: async (item: EdgeBatchItem) => void events.push(item) } as unknown as Queue<EdgeBatchItem>,
    DLQ_SHARDS: shards.bucket,
    R2_DLQ_PREFIX: 'dlq/',
    CLICK_REF_EDGE_KEYS_JSON: edgeKeyrings(),
  };
  const ctx = { waitUntil: (promise: Promise<unknown>) => void pending.push(promise) };
  return { env, ctx, reads, events, shards: shards.objects, settled: () => Promise.all(pending) };
}
