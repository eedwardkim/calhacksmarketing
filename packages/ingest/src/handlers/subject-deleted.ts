import { randomUUID } from 'node:crypto';
import { subjectDeletedDedupeKey, type SubjectDeletedPayload } from '@waggle/contracts/ingest';
import { enqueueWorkerJob, type EnqueueJobInput, type TenantTx } from '@waggle/db';
import { sql } from 'kysely';
import { claimDedupe } from '../dedupe';
import { EventRejection } from '../errors';
import type { BatchScope } from '../scope';
import { insertEvent } from '../stored-event';
import { findSubject, hashesOf, isTombstoned, lockSubjects, requireSubject, type SubjectKey, subjectKeyOf } from '../subjects';
import type { EventHandler } from './types';

export const handleSubjectDeleted: EventHandler<'subject.deleted'> = async (trx, scope, event) => {
  const { payload } = event;
  const isErasure = payload.reason === 'erased';
  if (!(isErasure ? scope.manifest.supports_erasure_webhook : scope.manifest.supports_opt_out)) throw new EventRejection('capability_disabled');

  const subjectKey = subjectKeyOf(payload);
  await lockSubjects(trx, scope.orgId, [subjectKey]);
  // Ahead of the tombstone check, so a retry of the very event that erased the subject reads as a duplicate.
  // The marker names nobody: whatever this event does, no row may point back at the subject afterwards.
  const key = subjectDeletedDedupeKey({ connectorId: scope.connectorId, eventId: event.event_id });
  if (!(await claimDedupe(trx, { orgId: scope.orgId, key, occurredAt: event.occurred_at, subjectIdHash: null }))) return 'duplicate';

  if (isErasure) await erase(trx, scope, subjectKey);
  else await optOut(trx, scope, subjectKey, payload);

  await insertEvent(trx, {
    orgId: scope.orgId,
    programId: scope.program.id,
    connectorId: scope.connectorId,
    eventId: event.event_id,
    eventType: event.event_type,
    occurredAt: event.occurred_at,
    provenance: event.provenance,
    payload: { reason: payload.reason, requested_at: payload.requested_at },
  });
  return 'accepted';
};

/**
 * Hard erasure, first half: from here on no event can bring the subject back. The worker deletes the data
 * and appends to the external ledger, because this role holds no credentials for either store.
 */
async function erase(trx: TenantTx, scope: BatchScope, key: SubjectKey): Promise<void> {
  const hashes = hashesOf(scope, key);
  if (await isTombstoned(trx, scope.orgId, hashes.all)) throw new EventRejection('erased_subject_tombstoned');

  const existing = await findSubject(trx, scope.orgId, key);
  const ledgerHash = existing?.ledger_hash ?? hashes.active;
  // One tombstone per key in the ring: whichever key is retired first, the erasure stays in force.
  await trx
    .insertInto('erasure_tombstone')
    .values([...new Set([ledgerHash, ...hashes.all])].map((hash) => ({
      org_id: scope.orgId, ledger_hash: hash, identity_namespace: key.identityNamespace, erased_at: sql<Date>`now()`, reason: 'erased',
    })))
    .onConflict((oc) => oc.doNothing())
    .execute();
  if (existing) {
    await trx
      .updateTable('subject')
      .set({ deleted_at: sql<Date>`now()`, ledger_hash: ledgerHash })
      .where('org_id', '=', scope.orgId)
      .where('id', '=', existing.id)
      .execute();
  }
  await enqueueLatest(trx, scope, {
    task: 'erasure.process',
    orgId: scope.orgId,
    payload: { ledger_hash: ledgerHash, identity_namespace: key.identityNamespace, subject_id: existing?.id ?? null, program_id: scope.program.id },
    jobKey: `erasure:${ledgerHash}`,
  });
}

/** Source-linking opt-out: the person's conversions keep counting, but as Unattributed (V3 §4.1 #7). */
async function optOut(trx: TenantTx, scope: BatchScope, key: SubjectKey, payload: SubjectDeletedPayload): Promise<void> {
  const subject = await requireSubject(trx, scope, key);
  const hashes = [...new Set([subject.ledgerHash, ...hashesOf(scope, key).all])];

  await sql`
    update subject set referrer_subject_id = null,
      opted_out_at = coalesce(opted_out_at, least(${payload.requested_at}::timestamptz, ${scope.receivedAt}::timestamptz))
    where org_id = ${scope.orgId} and id = ${subject.id}
  `.execute(trx);
  const touches = await trx.deleteFrom('touch').where('org_id', '=', scope.orgId).where('subject_id', '=', subject.id).returning('program_id').execute();
  await trx
    .updateTable('series_cohort_membership')
    .set({ origin_bucket_id: null })
    .where('org_id', '=', scope.orgId)
    .where('ledger_hash', 'in', hashes)
    .execute();
  // One statement: a row without its subject must never still carry the click that identifies the visit.
  await sql`
    update event set subject_id = null,
      ref_code = case when event_type in ('stage.entered', 'touch.bound') then null else ref_code end,
      click_id = case when event_type in ('stage.entered', 'touch.bound') then null else click_id end,
      link_version_id = case when event_type in ('stage.entered', 'touch.bound') then null else link_version_id end,
      payload_json = case when event_type in ('stage.entered', 'touch.bound')
        then payload_json - array['inline_ref', 'ref', 'via', 'utm', 'ref_code', 'click_id'] else payload_json end
    where org_id = ${scope.orgId} and subject_id = ${subject.id}
  `.execute(trx);
  // The rows stay, so replays of the same events are still recognized.
  await trx
    .updateTable('event_dedupe')
    .set({ subject_id_hash: null })
    .where('org_id', '=', scope.orgId)
    .where('subject_id_hash', 'in', hashes)
    .execute();

  for (const programId of new Set(touches.map((touch) => touch.program_id))) {
    await enqueueLatest(trx, scope, {
      task: 'attribution.rerun', orgId: scope.orgId, payload: { program_id: programId }, jobKey: `attribution:${programId}`,
    });
  }
}

/**
 * A running job keeps its key locked, and it may already have read the rows changed here. The work is then
 * queued under a key of its own instead of being dropped.
 */
async function enqueueLatest(trx: TenantTx, scope: BatchScope, job: EnqueueJobInput & { jobKey: string }): Promise<void> {
  if ((await enqueueWorkerJob(trx, job)) !== null) return;
  scope.warnings.add('job_key_locked');
  if ((await enqueueWorkerJob(trx, { ...job, jobKey: `${job.jobKey}:${randomUUID()}` })) === null) throw new Error('job could not be enqueued');
}
