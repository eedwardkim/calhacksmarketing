import { R2_REPLAY_LOOKBACK_HOURS, R2_REPLAY_MAX_SHARDS_PER_RUN } from '@waggle/contracts/constants';
import type { R2ShardRef, ScrubbedQuarantineRecord } from '@waggle/contracts/domain';
import { completeShard, dlqFolder, hashSubjectUnderAllKeys, parseShardKey, quarantineKey, readShardStates, scrubRecord, type ShardState, UnreadableLine } from '@waggle/governance';
import { ingestEdgeItems, UnknownRefTally, upsertUnknownRefCounts } from '@waggle/ingest';
import type { WorkerDeps } from '../container';
import { alert, errorClassOf, warn } from '../report';
import type { WorkerTask } from './index';

const HOUR_MS = 3_600_000;
const LIST_PAGE = 1_000;
/** Together with the run lock and a job beside this one, that is all of the worker's connections. */
const PARALLEL_SHARDS = 2;

export interface ReplaySummary {
  status: 'complete' | 'incomplete';
  /** Unfinished shards that were found, within the window or under the given prefixes. */
  pending: number;
  completed: number;
  failed: number;
  /** Taken by someone else in the meantime. */
  busy: number;
  /** Unfinished shards that this run did not get to. */
  remaining: number;
  events: number;
  duplicates: number;
  quarantined: number;
  /** The part of `events` on refs that belong to no organization. They are only counted, per host and day. */
  unknown_refs: number;
}

type ReplayDeps = Pick<WorkerDeps, 'db' | 'env' | 'replay'>;

/**
 * Stores what the edge could not deliver (V3 §10). Which shards are done is recorded for each object, so a
 * shard that arrives late or out of order is found like any other. The ingest pipeline recognizes repeated
 * events, so a shard can safely be started again from its first line. It cannot recognize a repeated hit on an
 * unknown ref, so those are written together with the completion of their shard.
 *
 * `prefixes` replaces the 48 hour window. The limit per run stays, and another run continues where this one ends.
 */
export async function replayDeadLetters(deps: ReplayDeps, { prefixes, signal, now = new Date() }: { prefixes?: readonly string[]; signal?: AbortSignal; now?: Date } = {}): Promise<ReplaySummary> {
  const pending = prefixes ? await listUnfinished(deps, prefixes) : withinWindow(await listUnfinished(deps, dayPrefixes(deps, now)), now);
  // New shards first: one that keeps failing must not use up the limit of every run.
  pending.sort((a, b) => Number(a.state !== 'new') - Number(b.state !== 'new') || (a.shard.objectKey < b.shard.objectKey ? -1 : 1));

  const summary = { completed: 0, failed: 0, busy: 0, events: 0, duplicates: 0, quarantined: 0, unknown_refs: 0 };
  const queue = pending.map((entry) => entry.shard);
  let claimed = 0;
  const work = async () => {
    while (!signal?.aborted && claimed < R2_REPLAY_MAX_SHARDS_PER_RUN) {
      const shard = queue.shift();
      if (!shard) return;
      claimed += 1; // ahead of the claim, so that two workers cannot both take the last place
      if ((await deps.replay.claimObject(shard.bucketPrefix, shard.objectKey, shard.etag)) !== 'claimed') {
        claimed -= 1;
        summary.busy += 1;
        continue;
      }
      await replayClaimed(deps, shard, now, summary);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_SHARDS }, work));
  return { status: queue.length === 0 && summary.failed === 0 && summary.busy === 0 ? 'complete' : 'incomplete', pending: pending.length, remaining: queue.length, ...summary };
}

async function replayClaimed(
  { db, env, replay }: ReplayDeps, shard: R2ShardRef, now: Date, summary: Pick<ReplaySummary, 'completed' | 'failed' | 'busy' | 'events' | 'duplicates' | 'quarantined' | 'unknown_refs'>,
): Promise<void> {
  const { bucketPrefix, objectKey, etag } = shard;
  try {
    const location = parseShardKey(objectKey);
    if (!location) throw new ReplayError('invalid_shard_key');
    const { batchId, day } = location;
    const quarantine = async (line: number, errorClass: string, record: ScrubbedQuarantineRecord['record']) => {
      await replay.writeQuarantine(quarantineKey({ day, batchId, line }), { batch_id: batchId, line, error_class: errorClass, quarantined_at: now.toISOString(), record });
      return 'quarantine' as const;
    };

    const unknownRefs = new UnknownRefTally(now);
    const result = await replay.replayShard(shard, async (record, line) => {
      if (record instanceof UnreadableLine) return quarantine(line, 'invalid_json', { unreadable: true, byte_length: record.byteLength });
      const scrub = () => scrubRecord(record, (orgId, namespace, id) => hashSubjectUnderAllKeys(env.ERASURE_LEDGER_KEYS_JSON, orgId, namespace, id));
      const unknownRef = unknownRefs.add(record);
      if (unknownRef === 'ok') return 'ok';
      if (unknownRef === 'duplicate_event') return 'dup';
      if (unknownRef !== null) return quarantine(line, unknownRef, scrub());
      const { results } = await ingestEdgeItems(db, { batchId, receivedAt: now.toISOString() }, [record]);
      const outcome = results[0];
      if (!outcome || outcome.retryable) throw new ReplayError(outcome?.reason_code ?? 'no_result');
      if (outcome.status === 'accepted') return 'ok';
      if (outcome.status === 'duplicate') return 'dup';
      return quarantine(line, outcome.reason_code, scrub());
    });
    const counts = unknownRefs.counts();
    const isCompleted = await db.transaction().execute(async (trx) => {
      const isFirst = await completeShard(trx, shard, { processed: result.processed + result.duplicates, quarantined: result.quarantined });
      if (isFirst) await upsertUnknownRefCounts(trx, counts);
      return isFirst;
    });
    if (!isCompleted) {
      // The lease ran out and another run took the shard over. Whichever run completes it counts its unknown refs.
      summary.busy += 1;
      return;
    }
    summary.completed += 1;
    summary.unknown_refs += counts.reduce((sum, { hits }) => sum + hits, 0);
    summary.events += result.processed;
    summary.duplicates += result.duplicates;
    summary.quarantined += result.quarantined;
  } catch (error) {
    const errorClass = errorClassOf(error);
    summary.failed += 1;
    warn('a dead-letter shard failed', { error_class: errorClass });
    await replay.markObjectFailed(bucketPrefix, objectKey, etag, errorClass);
  }
}

class ReplayError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'ReplayError';
  }
}

interface PendingShard {
  shard: R2ShardRef;
  state: ShardState;
}

async function listUnfinished({ db, replay }: ReplayDeps, prefixes: readonly string[]): Promise<PendingShard[]> {
  const pending: PendingShard[] = [];
  for (const prefix of new Set(prefixes)) {
    let token: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof replay.listShards>> = await replay.listShards(prefix, token, LIST_PAGE);
      for (const [shard, state] of await readShardStates(db, page.shards)) if (state !== 'completed') pending.push({ shard, state });
      token = page.nextToken;
    } while (token !== null);
  }
  return pending;
}

/** One day more than the window needs, to notice shards that have just dropped out of it unfinished. */
function dayPrefixes({ env }: ReplayDeps, now: Date): string[] {
  const folder = dlqFolder(env.R2_DLQ_PREFIX);
  const days = Math.ceil(R2_REPLAY_LOOKBACK_HOURS / 24) + 2;
  return Array.from({ length: days }, (_, i) => `${folder}/${new Date(now.getTime() - i * 24 * HOUR_MS).toISOString().slice(0, 10).replaceAll('-', '/')}/`);
}

/** By the time in the key or the time of the upload, whichever is later: an upload can finish long after it began. */
function withinWindow(pending: PendingShard[], now: Date): PendingShard[] {
  const cutoff = now.getTime() - R2_REPLAY_LOOKBACK_HOURS * HOUR_MS;
  const isRecent = ({ shard }: PendingShard) => Math.max(parseShardKey(shard.objectKey)?.writtenAt.getTime() ?? 0, Date.parse(shard.lastModified)) >= cutoff;
  const recent = pending.filter(isRecent);
  if (recent.length < pending.length) {
    // The runbook answer is a backfill with explicit prefixes (docs/deploy/r2-replay.md).
    alert('dead_letter_shards_outside_lookback', { shards: pending.length - recent.length, lookback_hours: R2_REPLAY_LOOKBACK_HOURS });
  }
  return recent;
}

export const replayDeadLettersJob: WorkerTask = async (deps, _payload, signal) => {
  await replayDeadLetters(deps, { signal });
};
