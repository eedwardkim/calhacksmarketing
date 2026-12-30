import type { ConnectionSettings } from '@waggle/contracts/dtos';
import type { ConnectionTestStatus } from '@waggle/contracts/enums';

export const POLL_INTERVAL_MS = 2_000;
export const POLL_ATTEMPTS = 15;

export type PollStep = 'finished' | 'again' | 'gave_up';

/** `attempt` counts from 1. A worker runs the test, and it may take longer than anybody watches a page. */
export function pollStep(status: ConnectionTestStatus | null, attempt: number): PollStep {
  if (status !== 'pending') return 'finished';
  return attempt < POLL_ATTEMPTS ? 'again' : 'gave_up';
}

/** Reads until there is a result or the attempts are used up. Rejects as soon as the signal aborts. */
export async function pollTest(
  read: (signal: AbortSignal) => Promise<ConnectionSettings>, signal: AbortSignal, wait: typeof pause = pause,
): Promise<{ connection: ConnectionSettings; finished: boolean }> {
  for (let attempt = 1; ; attempt += 1) {
    await wait(POLL_INTERVAL_MS, signal);
    const connection = await read(signal);
    const step = pollStep(connection.last_test_status, attempt);
    if (step !== 'again') return { connection, finished: step === 'finished' };
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}
