import type { DlqBindings } from './bindings';
import { writeShard } from './shards';

const RETRY_STEP_S = 60;
const MAX_RETRY_DELAY_S = 3600;

/**
 * Consumer of `waggle-clicks-dlq`. It only copies: each batch becomes one new NDJSON object, and the core's
 * replay job reads, validates and dedupes the records (V3 §5.3).
 */
export default {
  async queue(batch, env) {
    if (batch.messages.length === 0) return;
    try {
      await writeShard(env.DLQ_SHARDS, env.R2_DLQ_PREFIX, batch.messages.map((message) => message.body));
    } catch (error) {
      console.error(`[edge] ALERT ${batch.messages.length} dead-lettered events could not be written to R2: ${error instanceof Error ? error.name : typeof error}`);
      // Waits grow to an hour, so the 100 retries of wrangler.toml.example outlast an R2 outage of almost three days.
      for (const message of batch.messages) message.retry({ delaySeconds: Math.min(message.attempts * RETRY_STEP_S, MAX_RETRY_DELAY_S) });
      return;
    }
    batch.ackAll();
    console.error(`[edge] ALERT ${batch.messages.length} events were dead-lettered and written to R2`);
  },
} satisfies ExportedHandler<DlqBindings>;
