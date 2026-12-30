import type { Task, TaskList } from 'graphile-worker';
import type { WorkerDeps } from '../container';
import type { WorkerTaskName } from '../index';
import { errorClassOf, JobError } from '../report';
import { rerunAttribution } from './attribution-rerun';
import { sealProgramCycle } from './cycle-seal';
import { syncConnection } from './connector-sync';
import { testConnection } from './connector-test';
import { processErasure } from './erasure-process';
import { replayErasuresJob } from './erasure-replay';
import { replayDeadLettersJob } from './r2-replay';
import { purgeExpiredData } from './retention-purge';
import { rewrapSecrets } from './vault-rewrap';

/** `signal` aborts when the run is out of time. A job then stops at the next point where nothing gets lost. */
export type WorkerTask = (deps: WorkerDeps, payload: unknown, signal: AbortSignal) => Promise<void>;

const HANDLERS: Readonly<Record<WorkerTaskName, WorkerTask>> = {
  'erasure.process': processErasure,
  'erasure.replay': replayErasuresJob,
  'edge.r2_replay': replayDeadLettersJob,
  'attribution.rerun': rerunAttribution,
  'retention.purge': purgeExpiredData,
  'connector.test_connection': testConnection,
  'connector.sync': syncConnection,
  'vault.rewrap': rewrapSecrets,
  'cycle.seal': sealProgramCycle,
};

export function createWorkerTasks(deps: WorkerDeps, signal: AbortSignal): TaskList {
  return Object.fromEntries(
    Object.entries(HANDLERS).map(([name, handler]): [string, Task] => [
      name,
      async (payload) => {
        try {
          await handler(deps, payload, signal);
        } catch (error) {
          throw new JobError(errorClassOf(error));
        }
      },
    ]),
  );
}
