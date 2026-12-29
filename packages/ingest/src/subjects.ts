import { effectiveHmacKeyVersion } from '@waggle/contracts/ingest';
import type { TenantTx } from '@waggle/db';
import { sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { EventRejection } from './errors';
import { ledgerHashes, type LedgerHashes } from './ledger-hash';
import type { BatchScope } from './scope';

export interface SubjectKey {
  identityNamespace: string;
  externalSubjectId: string;
  hmacKeyVersion: number;
}

export interface Subject {
  id: string;
  /** Equals event_dedupe.subject_id_hash on every row about this subject (V3 §4.1). */
  ledgerHash: string;
  optedOut: boolean;
}

type SubjectScope = Pick<BatchScope, 'orgId' | 'env'> & { program: { id: string } };

export function subjectKeyOf(payload: { identity_namespace: string; external_subject_id: string; hmac_key_version?: number | undefined }): SubjectKey {
  const hmacKeyVersion = effectiveHmacKeyVersion(payload.external_subject_id, payload.hmac_key_version);
  if (hmacKeyVersion === null) throw new EventRejection('invalid_schema');
  return { identityNamespace: payload.identity_namespace, externalSubjectId: payload.external_subject_id, hmacKeyVersion };
}

/** referrer_subject_id shares the namespace of the subject it refers to. Null when absent or a self-referral. */
export function referrerKeyOf(subject: SubjectKey, referrerSubjectId: string | null | undefined): SubjectKey | null {
  if (!referrerSubjectId || referrerSubjectId === subject.externalSubjectId) return null;
  const hmacKeyVersion = effectiveHmacKeyVersion(referrerSubjectId) ?? 1;
  return { identityNamespace: subject.identityNamespace, externalSubjectId: referrerSubjectId, hmacKeyVersion };
}

export function hashesOf(scope: Pick<BatchScope, 'orgId' | 'env'>, key: SubjectKey): LedgerHashes {
  return ledgerHashes(scope.env.ERASURE_LEDGER_KEYS_JSON, scope.orgId, key.identityNamespace, key.externalSubjectId);
}

/**
 * Serializes all events about these subjects until commit. Without it an erasure could commit between the
 * tombstone check and the insert of another event and leave the subject resurrected.
 * The sorted order keeps two events that name each other's subject from deadlocking.
 */
export async function lockSubjects(trx: TenantTx, orgId: string, keys: readonly (SubjectKey | null)[]): Promise<void> {
  const names = keys
    .filter((key) => key !== null)
    .map((key) => `subject:${orgId.toLowerCase()}:${key.identityNamespace}:${key.externalSubjectId}`)
    .sort();
  for (const name of names) await sql`select pg_advisory_xact_lock(hashtextextended(${name}, 0))`.execute(trx);
}

export async function isTombstoned(trx: TenantTx, orgId: string, ledgerHashes: readonly string[]): Promise<boolean> {
  const row = await trx
    .selectFrom('erasure_tombstone')
    .select('ledger_hash')
    .where('org_id', '=', orgId)
    .where('ledger_hash', 'in', [...ledgerHashes])
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

export interface SubjectRow {
  id: string;
  ledger_hash: string | null;
  opted_out_at: Date | null;
  deleted_at: Date | null;
}

export async function findSubject(trx: TenantTx, orgId: string, key: SubjectKey): Promise<SubjectRow | undefined> {
  return trx
    .selectFrom('subject')
    .select(['id', 'ledger_hash', 'opted_out_at', 'deleted_at'])
    .where('org_id', '=', orgId)
    .where('identity_namespace', '=', key.identityNamespace)
    .where('external_subject_id', '=', key.externalSubjectId)
    .executeTakeFirst();
}

/** Finds or creates the subject. Returns null instead when it was erased. The caller holds its lock. */
export async function admitSubject(trx: TenantTx, scope: SubjectScope, key: SubjectKey): Promise<Subject | null> {
  const hashes = hashesOf(scope, key);
  if (await isTombstoned(trx, scope.orgId, hashes.all)) return null;

  const existing = await findSubject(trx, scope.orgId, key);
  if (existing) {
    // Marked for erasure, and only the worker's cleanup is still outstanding.
    if (existing.deleted_at !== null) return null;
    if (existing.ledger_hash === null) {
      await trx.updateTable('subject').set({ ledger_hash: hashes.active }).where('org_id', '=', scope.orgId).where('id', '=', existing.id).execute();
    }
    return { id: existing.id, ledgerHash: existing.ledger_hash ?? hashes.active, optedOut: existing.opted_out_at !== null };
  }

  const id = uuidv7();
  await trx
    .insertInto('subject')
    .values({
      org_id: scope.orgId,
      id,
      identity_namespace: key.identityNamespace,
      external_subject_id: key.externalSubjectId,
      hmac_key_version: key.hmacKeyVersion,
      ledger_hash: hashes.active,
      first_seen_program_id: scope.program.id,
    })
    .execute();
  return { id, ledgerHash: hashes.active, optedOut: false };
}

export async function requireSubject(trx: TenantTx, scope: SubjectScope, key: SubjectKey): Promise<Subject> {
  const subject = await admitSubject(trx, scope, key);
  if (subject === null) throw new EventRejection('erased_subject_tombstoned');
  return subject;
}

/** Records the first known referrer and returns it. An erased referrer counts as absent and is never recreated. */
export async function linkReferrer(trx: TenantTx, scope: SubjectScope, subject: Subject, referrerKey: SubjectKey | null): Promise<Subject | null> {
  if (referrerKey === null) return null;
  const referrer = await admitSubject(trx, scope, referrerKey);
  if (referrer === null) return null;
  await trx
    .updateTable('subject')
    .set({ referrer_subject_id: referrer.id })
    .where('org_id', '=', scope.orgId)
    .where('id', '=', subject.id)
    .where('referrer_subject_id', 'is', null)
    .execute();
  return referrer;
}
