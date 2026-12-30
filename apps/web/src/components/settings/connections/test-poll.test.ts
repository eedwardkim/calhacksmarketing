import type { ConnectionTestStatus } from '@waggle/contracts/enums';
import { describe, expect, it, vi } from 'vitest';
import { connection } from '../testing';
import { resultText } from './connection-test';
import { POLL_ATTEMPTS, POLL_INTERVAL_MS, pollStep, pollTest } from './test-poll';

const noWait = async () => undefined;
const reads = (...statuses: (ConnectionTestStatus | null)[]) => {
  let call = 0;
  return vi.fn(async () => connection({ last_test_status: statuses[Math.min(call++, statuses.length - 1)] ?? null }));
};

describe('pollStep', () => {
  it('goes on only while there is no result, and not forever', () => {
    expect(pollStep('pending', 1)).toBe('again');
    expect(pollStep('pending', POLL_ATTEMPTS - 1)).toBe('again');
    expect(pollStep('pending', POLL_ATTEMPTS)).toBe('gave_up');
    for (const status of ['ok', 'failed', null] as const) expect(pollStep(status, 1)).toBe('finished');
    expect(pollStep('ok', POLL_ATTEMPTS)).toBe('finished');
  });
});

describe('pollTest', () => {
  it('returns the first result', async () => {
    const read = reads('pending', 'pending', 'failed');
    await expect(pollTest(read, new AbortController().signal, noWait)).resolves.toMatchObject({ finished: true, connection: { last_test_status: 'failed' } });
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('gives up without a result after the last attempt', async () => {
    const read = reads('pending');
    await expect(pollTest(read, new AbortController().signal, noWait)).resolves.toMatchObject({ finished: false });
    expect(read).toHaveBeenCalledTimes(POLL_ATTEMPTS);
  });

  it('stops waiting, and reads nothing more, when the page is left', async () => {
    vi.useFakeTimers();
    try {
      const read = reads('pending');
      const leaving = new AbortController();
      const polled = pollTest(read, leaving.signal);
      const stopped = expect(polled).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2 + 1);
      leaving.abort();
      await stopped;
      expect(read).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

it('names the reason of a failed test', () => {
  expect(resultText({ last_test_status: 'ok', last_error_class: null })).toBe('The test passed.');
  expect(resultText({ last_test_status: 'failed', last_error_class: 'timeout' })).toContain('The test failed (timeout).');
});
