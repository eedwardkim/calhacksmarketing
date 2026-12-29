import type { EventEnvelope } from '@waggle/contracts';
import type { OutboxStore } from '@waggle/conversion-sdk';

export interface OutboxTx {
  append(event: EventEnvelope): void;
  /** Changes to the origin's own state that belong to the same transaction. */
  onCommit(effect: () => void): void;
}

/** Implements the store that flushOutbox() of the SDK drains, so a test can also deliver to a running core. */
export interface MemoryOutbox extends OutboxStore {
  /** Keeps nothing of `work` when it throws. */
  transaction<Result>(work: (tx: OutboxTx) => Promise<Result>): Promise<Result>;
  /** All committed events, delivered or not, oldest first. */
  readonly events: readonly EventEnvelope[];
}

/** Stands in for the outbox table that a real origin keeps in its own database. */
export function createMemoryOutbox(): MemoryOutbox {
  const events: EventEnvelope[] = [];
  const settled = new Set<string>();

  return {
    events,
    async transaction(work) {
      const written: EventEnvelope[] = [];
      const effects: (() => void)[] = [];
      const result = await work({
        append: (event) => void written.push(event),
        onCommit: (effect) => void effects.push(effect),
      });
      events.push(...written);
      for (const effect of effects) effect();
      return result;
    },
    pending: async (limit) => events.filter(({ event_id }) => !settled.has(event_id)).slice(0, limit),
    settle: async (results) => {
      for (const { event_id, outcome } of results) if (outcome !== 'retry') settled.add(event_id);
    },
  };
}
