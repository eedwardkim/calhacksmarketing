import { MESSAGE_HASH_TTL_D } from '@waggle/contracts/constants';
import { countDefaultPartitionRows, purgeOrganization, purgeUnknownRefCounters } from '@waggle/governance';
import { addJob, scheduleKey } from '../jobs';
import { listComplianceOrgIds } from '../orgs';
import { alert, errorClassOf, JobError, warn } from '../report';
import type { WorkerTask } from './index';

/** V3 §5.4 lists redacted payloads and message hashes together. */
const QUARANTINE_MAX_AGE_DAYS = MESSAGE_HASH_TTL_D;

/** The daily retention run over every organization, one after the other. It issues no DDL (V3 §5.4). */
export const purgeExpiredData: WorkerTask = async ({ db, quarantine }, _payload, signal) => {
  // First, so that no failure further down can hide it. Creating partitions is the migrator's job.
  const misplaced = await countDefaultPartitionRows(db);
  if (misplaced.event > 0 || misplaced.eventDedupe > 0) {
    alert('default_partition_not_empty', { event_default: misplaced.event, event_dedupe_default: misplaced.eventDedupe });
  }

  const failures: string[] = [];
  let isComplete = true;
  for (const orgId of await listComplianceOrgIds(db)) {
    try {
      const { counts, complete } = await purgeOrganization(db, orgId, signal);
      isComplete &&= complete;
      if (Object.keys(counts).length > 0) warn('retention purge', { org_id: orgId, ...counts });
    } catch (error) {
      // One organization's problem must not keep the others' data past its limit.
      failures.push(errorClassOf(error));
      warn('retention purge failed', { org_id: orgId, error_class: errorClassOf(error) });
    }
    if (!isComplete) break;
  }
  if (isComplete) {
    await purgeUnknownRefCounters(db);
    await quarantine.purge(new Date(), QUARANTINE_MAX_AGE_DAYS);
  } else {
    // Out of time. The next run goes on with whatever is still due.
    await addJob(db, 'retention.purge', { jobKey: scheduleKey('retention.purge') });
  }
  const [failure] = failures;
  if (failure !== undefined) throw new JobError(failure);
};
