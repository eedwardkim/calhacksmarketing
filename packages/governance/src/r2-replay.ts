import { R2_REPLAY_LEASE_EXPIRE_S } from '@waggle/contracts/constants';
import type { R2ShardRef, ShardResult } from '@waggle/contracts/domain';
import type { WorkerEnv } from '@waggle/contracts/env';
import type { R2ReplayNodePort } from '@waggle/contracts/ports';
import type { Database } from '@waggle/db';
import { type Kysely, sql } from 'kysely';
import { GovernanceError } from './errors';
import { createS3Bucket, type ObjectBucket } from './object-bucket';
import { assertScrubbed, isQuarantineKey } from './quarantine';

/** `<folder>/YYYY/MM/DD/HH/MM/<batch_uuid>.ndjson`, as the edge's dead-letter consumer writes it. */
const SHARD_KEY = /^(.+)\/(\d{4})\/(\d{2})\/(\d{2})\/(\d{2})\/(\d{2})\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.ndjson$/;
/** A shard holds at most one queue batch: 100 messages of 128 KB. */
const MAX_SHARD_BYTES = 16 * 1024 * 1024;
const ERROR_CLASS = /^[A-Za-z0-9_.:-]{1,64}$/;

type DlqEnv = Pick<WorkerEnv, 'R2_DLQ_BUCKET' | 'R2_DLQ_ENDPOINT' | 'R2_DLQ_PREFIX' | 'R2_DLQ_ACCESS_KEY_ID' | 'R2_DLQ_SECRET_ACCESS_KEY'>;

export interface R2ReplayNodePortDeps {
  /** The app_worker pool: r2_replay_object is granted to that role alone (V3 §5.1). */
  db: Kysely<Database>;
  env: DlqEnv;
  /** Replaces the configured bucket. */
  bucket?: ObjectBucket;
}

/** Given to `onRecord` in place of a line that is not JSON. The text itself is dropped, because nobody checked it. */
export class UnreadableLine {
  constructor(readonly byteLength: number) {}
}

export function createDlqBucket(env: DlqEnv): ObjectBucket {
  return createS3Bucket({
    endpoint: env.R2_DLQ_ENDPOINT,
    bucket: env.R2_DLQ_BUCKET,
    accessKeyId: env.R2_DLQ_ACCESS_KEY_ID,
    secretAccessKey: env.R2_DLQ_SECRET_ACCESS_KEY,
  });
}

/** The configured prefix without slashes at either end, exactly as the edge normalizes it. */
export function dlqFolder(prefix: string): string {
  return prefix.replace(/^\/+|\/+$/g, '') || 'dlq';
}

export function parseShardKey(key: string): { folder: string; day: string; writtenAt: Date; batchId: string } | null {
  const [, folder, year, month, day, hour, minute, batchId] = SHARD_KEY.exec(key) ?? [];
  if (folder === undefined || batchId === undefined) return null;
  const writtenAt = new Date(`${year}-${month}-${day}T${hour}:${minute}:00.000Z`);
  return Number.isNaN(writtenAt.getTime()) ? null : { folder, day: `${year}-${month}-${day}`, writtenAt, batchId };
}

export function createR2ReplayNodePort({ db, env, bucket = createDlqBucket(env) }: R2ReplayNodePortDeps): R2ReplayNodePort {
  const folder = dlqFolder(env.R2_DLQ_PREFIX);

  return {
    /** Any order of arrival is fine: a shard is skipped because of its own row and never because of a later one. */
    async listShards(prefix, continuationToken, limit) {
      if (!prefix.startsWith(`${folder}/`)) throw new GovernanceError('invalid_prefix');
      const { objects, nextToken } = await bucket.list({ prefix, pageToken: continuationToken, limit });
      const shards = objects
        .filter((object) => parseShardKey(object.key)?.folder === folder)
        // Always the configured folder, so that a backfill of one hour claims the same row as a normal run.
        .map(({ key, etag, sizeBytes, lastModified }): R2ShardRef => ({ bucketPrefix: folder, objectKey: key, etag, sizeBytes, lastModified }));
      return { shards, nextToken };
    },

    async claimObject(bucketPrefix, objectKey, etag) {
      // V3 §5.3, verbatim but for the lease, which comes from the constant.
      const { rows } = await sql<{ status: string }>`
        insert into r2_replay_object (bucket_prefix, object_key, etag, status, attempts)
        values (${bucketPrefix}, ${objectKey}, ${etag}, 'processing', 1)
        on conflict (bucket_prefix, object_key, etag) do update
        set status = 'processing', attempts = r2_replay_object.attempts + 1, updated_at = now()
        where r2_replay_object.status = 'failed'
          or (r2_replay_object.status = 'processing'
            and r2_replay_object.updated_at < now() - make_interval(secs => ${R2_REPLAY_LEASE_EXPIRE_S}))
        returning status
      `.execute(db);
      if (rows.length > 0) return 'claimed';
      const row = await db
        .selectFrom('r2_replay_object')
        .select('status')
        .where('bucket_prefix', '=', bucketPrefix)
        .where('object_key', '=', objectKey)
        .where('etag', '=', etag)
        .executeTakeFirst();
      return row?.status === 'completed' ? 'already_completed' : 'busy';
    },

    async markObjectCompleted(bucketPrefix, objectKey, etag, stats) {
      await completeShard(db, { bucketPrefix, objectKey, etag }, stats);
    },

    async markObjectFailed(bucketPrefix, objectKey, etag, errorClass) {
      await db
        .updateTable('r2_replay_object')
        // A class and never a message, which could quote the record.
        .set({ status: 'failed', last_error_class: ERROR_CLASS.test(errorClass) ? errorClass : 'unknown', updated_at: sql<Date>`now()` })
        .where('bucket_prefix', '=', bucketPrefix)
        .where('object_key', '=', objectKey)
        .where('etag', '=', etag)
        // Whoever took over an expired lease may have completed the shard in the meantime.
        .where('status', '=', 'processing')
        .execute();
    },

    async replayShard(shard, onRecord) {
      if (shard.sizeBytes > MAX_SHARD_BYTES) throw new GovernanceError('shard_too_large');
      const text = new TextDecoder('utf-8').decode(await bucket.read(shard.objectKey, shard.etag));
      const result: ShardResult = { processed: 0, duplicates: 0, quarantined: 0 };
      for (const [index, line] of text.split('\n').entries()) {
        if (line.trim() === '') continue;
        // In order and one at a time: the pool is small, and later records may repeat earlier ones.
        const outcome = await onRecord(parseLine(line), index + 1);
        if (outcome === 'quarantine') result.quarantined += 1;
        else if (outcome === 'dup') result.duplicates += 1;
        else result.processed += 1;
      }
      return result;
    },

    async writeQuarantine(key, payload) {
      if (!isQuarantineKey(key)) throw new GovernanceError('invalid_quarantine_key');
      assertScrubbed(payload);
      await bucket.write(key, JSON.stringify(payload));
    },
  };
}

/**
 * Ends the claim on a shard and tells whether this call did it. False means that whoever took over an expired
 * lease was first. In a transaction, whatever is committed along with a `true` happens once per shard, however
 * often the shard was started.
 */
export async function completeShard(
  db: Kysely<Database>, { bucketPrefix, objectKey, etag }: Pick<R2ShardRef, 'bucketPrefix' | 'objectKey' | 'etag'>, { processed, quarantined }: { processed: number; quarantined: number },
): Promise<boolean> {
  const row = await db
    .updateTable('r2_replay_object')
    .set({
      status: 'completed', processed_count: processed, quarantined_count: quarantined, last_error_class: null,
      processed_at: sql<Date>`now()`, updated_at: sql<Date>`now()`,
    })
    .where('bucket_prefix', '=', bucketPrefix)
    .where('object_key', '=', objectKey)
    .where('etag', '=', etag)
    .where('status', '=', 'processing')
    .returning('object_key')
    .executeTakeFirst();
  return row !== undefined;
}

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return new UnreadableLine(Buffer.byteLength(line));
  }
}

export type ShardState = 'new' | 'failed' | 'processing' | 'completed';

/** What is known about each shard, in one query per page of a listing. */
export async function readShardStates(db: Kysely<Database>, shards: readonly R2ShardRef[]): Promise<Map<R2ShardRef, ShardState>> {
  const states = new Map<R2ShardRef, ShardState>(shards.map((shard) => [shard, 'new']));
  if (shards.length === 0) return states;
  const { rows } = await sql<{ bucket_prefix: string; object_key: string; etag: string; status: Exclude<ShardState, 'new'> }>`
    select bucket_prefix, object_key, etag, status from r2_replay_object
    where bucket_prefix = any(${[...new Set(shards.map((shard) => shard.bucketPrefix))]}::text[])
      and object_key = any(${shards.map((shard) => shard.objectKey)}::text[])
  `.execute(db);
  const known = new Map(rows.map((row) => [JSON.stringify([row.bucket_prefix, row.object_key, row.etag]), row.status]));
  for (const shard of shards) states.set(shard, known.get(JSON.stringify([shard.bucketPrefix, shard.objectKey, shard.etag])) ?? 'new');
  return states;
}
