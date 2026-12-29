import { v7 as uuidv7 } from 'uuid';

const KEY_ATTEMPTS = 3;

/** `dlq/YYYY/MM/DD/HH/MM/<batch_uuid>.ndjson` in UTC. The prefix may be configured with or without slashes. */
export function shardKey(prefix: string | undefined, now: Date, batchId: string): string {
  const folder = (prefix ?? '').replace(/^\/+|\/+$/g, '') || 'dlq';
  return `${folder}/${now.toISOString().slice(0, 16).replace(/[-T:]/g, '/')}/${batchId}.ndjson`;
}

/**
 * Writes one immutable NDJSON object and returns its key. The core remembers each object by key and etag
 * (V3 §5.3), so an existing one must never change: the write only succeeds where nothing exists yet.
 */
export async function writeShard(bucket: R2Bucket, prefix: string | undefined, records: readonly unknown[], now = new Date()): Promise<string> {
  const body = records.map((record) => `${JSON.stringify(record) ?? 'null'}\n`).join('');
  for (let attempt = 0; attempt < KEY_ATTEMPTS; attempt++) {
    const key = shardKey(prefix, now, uuidv7());
    const written = await bucket.put(key, body, { onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: 'application/x-ndjson' } });
    if (written !== null) return key;
  }
  throw new Error('no unused shard key');
}
