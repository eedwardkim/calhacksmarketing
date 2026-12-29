import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { fakeBucket } from '../test/fakes';
import dlqWorker from './dlq-worker';

let logged: MockInstance<typeof console.error>;
beforeEach(() => void (logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)));
afterEach(() => void vi.restoreAllMocks());

function batchOf(bodies: unknown[], attempts = 1) {
  const messages = bodies.map((body) => ({ body, attempts, ack: vi.fn(), retry: vi.fn() }));
  const ackAll = vi.fn();
  return { messages, ackAll, batch: { queue: 'waggle-clicks-dlq', messages, ackAll, retryAll: vi.fn() } as unknown as MessageBatch };
}

describe('dead-letter consumer', () => {
  it('copies a batch into one shard, whatever its records look like, and then acknowledges it', async () => {
    const { bucket, objects } = fakeBucket();
    const { batch, ackAll } = batchOf([{ event_id: 'a' }, 'not an event']);
    await dlqWorker.queue(batch, { DLQ_SHARDS: bucket, R2_DLQ_PREFIX: 'dlq/' });
    expect([...objects.values()]).toEqual(['{"event_id":"a"}\n"not an event"\n']);
    expect(ackAll).toHaveBeenCalledOnce();
  });

  it.each([[1, 60], [10, 600], [100, 3600]])('keeps the batch when R2 is down: attempt %i waits %i s', async (attempts, delaySeconds) => {
    const bucket = { put: async () => { throw new Error('secret detail'); } } as unknown as R2Bucket;
    const { batch, messages, ackAll } = batchOf([{}, {}], attempts);
    await dlqWorker.queue(batch, { DLQ_SHARDS: bucket, R2_DLQ_PREFIX: 'dlq/' });
    expect(ackAll).not.toHaveBeenCalled();
    for (const message of messages) expect(message.retry).toHaveBeenCalledExactlyOnceWith({ delaySeconds });
    expect(logged.mock.calls.flat().join()).toContain('ALERT');
    expect(logged.mock.calls.flat().join()).not.toContain('secret detail');
  });

  it('writes nothing for an empty batch', async () => {
    const { bucket, objects } = fakeBucket();
    await dlqWorker.queue(batchOf([]).batch, { DLQ_SHARDS: bucket, R2_DLQ_PREFIX: 'dlq/' });
    expect(objects.size).toBe(0);
  });
});
