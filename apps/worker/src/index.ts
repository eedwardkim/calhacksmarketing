import type { Task } from 'graphile-worker';

/** Every task identifier the worker accepts (V3 §9.4, L6). app_web may enqueue only a subset (V3 §5.1). */
export const WORKER_TASK_NAMES = [
  'erasure.process',
  'erasure.replay',
  'edge.r2_replay',
  'attribution.rerun',
  'retention.purge',
  'connector.test_connection',
  'connector.sync',
  'vault.rewrap',
  'cycle.seal',
] as const;

export type WorkerTaskName = (typeof WORKER_TASK_NAMES)[number];

/** Handlers by task name. Empty until L6, so a run would leave queued jobs untouched instead of failing them. */
export const workerTasks: Readonly<Partial<Record<WorkerTaskName, Task>>> = {};
