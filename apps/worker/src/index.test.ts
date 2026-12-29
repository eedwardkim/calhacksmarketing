import { ENQUEUEABLE_TASKS } from '@waggle/contracts';
import { describe, expect, it } from 'vitest';
import { WORKER_TASK_NAMES } from './index';

describe('WORKER_TASK_NAMES', () => {
  it('covers every task app_web is allowed to enqueue', () => {
    expect(WORKER_TASK_NAMES).toEqual(expect.arrayContaining([...ENQUEUEABLE_TASKS]));
    expect(new Set(WORKER_TASK_NAMES).size).toBe(WORKER_TASK_NAMES.length);
  });
});
