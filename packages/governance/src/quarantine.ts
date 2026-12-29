import type { ScrubbedQuarantineRecord } from '@waggle/contracts/domain';
import { EdgeBatchItemSchema, IdentityNamespaceSchema } from '@waggle/contracts/ingest';
import { UuidSchema } from '@waggle/contracts/primitives';
import { mapLimit } from './concurrency';
import { GovernanceError } from './errors';
import type { ObjectBucket } from './object-bucket';

const ROOT = 'quarantine/';
const RECORD_KEY = /^quarantine\/(\d{4})\/(\d{2})\/(\d{2})\/[0-9a-f-]{36}_\d{1,9}\.json$/;
const REF_TEXT = /^[0-9a-z]{7}(?:\.[0-9a-z]{36})?$/i;
const PARALLEL_REQUESTS = 8;
const PAGE = 500;
/** Names that may not occur in a stored record, whatever they hold. */
const IDENTITY_NAME = /external_subject_id|referrer_subject_id|e-?mail|secret|token|passw|authorization/i;
const EMAIL_LIKE = /[^\s@]+@[^\s@]+/;

/** The keyed hashes of a subject, under every key of the ledger ring. */
export type SubjectHasher = (orgId: string, namespace: string, externalSubjectId: string) => string[];

export const QUARANTINE_HASHES_FIELD = 'subject_ledger_hashes';

/**
 * Reduces a rejected record to what is known to be harmless. It keeps the fields of an edge item whose value
 * has the expected shape and names the known ones that do not. Anything else is only counted, because even
 * the name of an unknown field could be somebody's address.
 *
 * A subject id is replaced by its keyed hashes, by which erasure.process later finds the record again.
 */
export function scrubRecord(raw: unknown, hashSubject: SubjectHasher): ScrubbedQuarantineRecord['record'] {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { unreadable: true };
  const source = raw as Record<string, unknown>;
  const kept: Record<string, unknown> = {};
  const invalid: string[] = [];
  let unknownFields = 0;
  for (const [name, value] of Object.entries(source)) {
    if (!isEdgeField(name)) unknownFields += 1;
    else if (hasExpectedShape(name, value)) kept[name] = value;
    else invalid.push(name);
  }
  const hashes = [...new Set(identitiesIn(source).flatMap(({ orgId, namespace, id }) => hashSubject(orgId, namespace, id)))];
  return {
    ...kept,
    ...(invalid.length > 0 ? { invalid_fields: invalid.sort() } : {}),
    ...(unknownFields > 0 ? { unknown_field_count: unknownFields } : {}),
    ...(hashes.length > 0 ? { [QUARANTINE_HASHES_FIELD]: hashes } : {}),
  };
}

type EdgeField = keyof typeof EdgeBatchItemSchema.shape;

function isEdgeField(name: string): name is EdgeField {
  return Object.hasOwn(EdgeBatchItemSchema.shape, name);
}

function hasExpectedShape(name: EdgeField, value: unknown): boolean {
  if (!EdgeBatchItemSchema.shape[name].safeParse(value).success) return false;
  // The wire schema only bounds the length of a ref, and any text would pass that.
  return !(name === 'ref_code' || name === 'via_ref') || value === null || REF_TEXT.test(String(value));
}

/** Every subject named at any depth. The organization is only known at the top of a record. */
function identitiesIn(source: Record<string, unknown>): { orgId: string; namespace: string; id: string }[] {
  const org = UuidSchema.safeParse(source.org_id);
  if (!org.success) return [];
  const found: { orgId: string; namespace: string; id: string }[] = [];
  const visit = (value: unknown, inherited: string | null, depth: number) => {
    if (typeof value !== 'object' || value === null || depth > 8) return;
    const fields = value as Record<string, unknown>;
    const own = IdentityNamespaceSchema.safeParse(fields.identity_namespace);
    const namespace = own.success ? own.data : inherited;
    for (const id of [fields.external_subject_id, fields.referrer_subject_id]) {
      if (typeof id === 'string' && namespace !== null) found.push({ orgId: org.data, namespace, id });
    }
    for (const child of Object.values(fields)) visit(child, namespace, depth + 1);
  };
  visit(source, null, 0);
  return found;
}

/** The last check before a write, for a caller that did not use scrubRecord. */
export function assertScrubbed(payload: ScrubbedQuarantineRecord): void {
  const isClean = (value: unknown): boolean => {
    if (typeof value === 'string') return !EMAIL_LIKE.test(value);
    if (typeof value !== 'object' || value === null) return true;
    return Object.entries(value).every(([name, entry]) => !IDENTITY_NAME.test(name) && !EMAIL_LIKE.test(name) && isClean(entry));
  };
  if (!isClean(payload)) throw new GovernanceError('unscrubbed_record');
}

/** `day` is the day of the shard and not of the run, so that a repeated shard writes the same objects again. */
export function quarantineKey({ day, batchId, line }: { day: string; batchId: string; line: number }): string {
  const key = `${ROOT}${day.replaceAll('-', '/')}/${batchId}_${line}.json`;
  if (!isQuarantineKey(key)) throw new GovernanceError('invalid_quarantine_key');
  return key;
}

export function isQuarantineKey(key: string): boolean {
  return RECORD_KEY.test(key);
}

export interface QuarantineStore {
  /** Deletes every record that carries one of these hashes. */
  eraseSubject(ledgerHashes: readonly string[]): Promise<{ scanned: number; deleted: number }>;
  /** Deletes the records of days that ended more than `maxAgeDays` ago. */
  purge(now: Date, maxAgeDays: number): Promise<{ deleted: number }>;
}

/** R2ReplayNodePort has no delete, and its callers need none. Erasure and retention do. */
export function createQuarantineStore(bucket: ObjectBucket): QuarantineStore {
  async function forEachPage(run: (keys: string[]) => Promise<void>): Promise<void> {
    let pageToken: string | null = null;
    do {
      const page = await bucket.list({ prefix: ROOT, pageToken, limit: PAGE });
      await run(page.objects.map((object) => object.key).filter(isQuarantineKey));
      pageToken = page.nextToken;
    } while (pageToken !== null);
  }

  return {
    async eraseSubject(ledgerHashes) {
      const wanted = new Set(ledgerHashes);
      let scanned = 0;
      let deleted = 0;
      await forEachPage(async (keys) => {
        const matches = await mapLimit(keys, PARALLEL_REQUESTS, async (key) => {
          const text = new TextDecoder().decode(await bucket.read(key));
          return hashesOf(text).some((hash) => wanted.has(hash)) ? key : null;
        });
        const found = matches.filter((key) => key !== null);
        await mapLimit(found, PARALLEL_REQUESTS, (key) => bucket.remove(key));
        scanned += keys.length;
        deleted += found.length;
      });
      return { scanned, deleted };
    },

    async purge(now, maxAgeDays) {
      const cutoff = new Date(now.getTime() - maxAgeDays * 86_400_000).toISOString().slice(0, 10);
      let deleted = 0;
      await forEachPage(async (keys) => {
        const expired = keys.filter((key) => key.slice(ROOT.length, ROOT.length + 10).replaceAll('/', '-') < cutoff);
        await mapLimit(expired, PARALLEL_REQUESTS, (key) => bucket.remove(key));
        deleted += expired.length;
      });
      return { deleted };
    },
  };
}

function hashesOf(text: string): string[] {
  return text.match(/el_v\d{1,3}_[0-9a-f]{64}/g) ?? [];
}
