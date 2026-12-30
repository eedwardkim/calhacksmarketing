import { type IngestBatchRequest, IngestBatchRequestSchema, type ReasonCode } from '@waggle/contracts';
import { createIngestClient, flushOutbox } from '@waggle/conversion-sdk';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { progressJourney } from './journeys';
import { generateSimulatorKeys } from './keys';
import { createMemoryOutbox } from './outbox';
import { loadTenant, SIMULATED_TENANTS } from './tenant';

const tenant = loadTenant(SIMULATED_TENANTS.progressOrigin);
const now = new Date('2026-10-01T12:00:00.000Z');
const [first, second, third] = progressJourney({ tenant, subjectKeys: generateSimulatorKeys().subject, originUserId: 'user-42', startAt: now });
if (!first || !second || !third) throw new Error('the journey is too short');

describe('createMemoryOutbox', () => {
  it('commits events and state together, and neither when the work fails', async () => {
    const outbox = createMemoryOutbox();
    const effects: string[] = [];
    const seen = await outbox.transaction(async (tx) => {
      tx.append(first);
      tx.onCommit(() => void effects.push('committed'));
      return [outbox.events.length, effects.length];
    });
    expect([seen, outbox.events, effects]).toEqual([[0, 0], [first], ['committed']]);

    await expect(outbox.transaction(async (tx) => {
      tx.append(second);
      tx.onCommit(() => void effects.push('lost'));
      throw new Error('constraint violated');
    })).rejects.toThrow('constraint violated');
    expect([outbox.events, effects]).toEqual([[first], ['committed']]);
  });

  it('feeds the ingest client of the SDK until core has settled every event', async () => {
    const outbox = createMemoryOutbox();
    await outbox.transaction(async (tx) => [first, second, third].forEach((event) => tx.append(event)));

    const batches: IngestBatchRequest[] = [];
    const client = createIngestClient({
      baseUrl: 'https://core.example', apiKey: 'test-key', signingSecret: randomBytes(32).toString('base64url'), programKey: tenant.program.key,
      now: () => now,
      fetch: async (_url, init) => {
        const batch = IngestBatchRequestSchema.parse(JSON.parse(Buffer.from(init?.body as Uint8Array).toString()));
        batches.push(batch);
        const answers = ([['accepted', 'ok'], ['rejected', 'internal_error'], ['rejected', 'unknown_stage_key']] as const).slice(0, batch.events.length);
        const results = answers.map(([status, code], index) => ({
          index, event_id: batch.events[index]?.event_id, status, reason_code: code satisfies ReasonCode, retryable: code === 'internal_error',
        }));
        return Response.json({ batch_id: batch.batch_id, received_at: now.toISOString(), summary: { accepted: 0, duplicate: 0, rejected: 0 }, results }, { status: 207 });
      },
    });
    await flushOutbox(outbox, client);
    expect(await outbox.pending(10)).toEqual([second]); // delivered, to be retried, refused for good
    await flushOutbox(outbox, client);
    expect(await outbox.pending(10)).toEqual([]);
    expect(batches.map(({ events }) => events.length)).toEqual([3, 1]);
    expect(outbox.events).toEqual([first, second, third]);
  });
});
