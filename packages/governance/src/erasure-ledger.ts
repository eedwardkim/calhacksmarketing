import { createHash, createHmac } from 'node:crypto';
import type { HmacKeyring } from '@waggle/contracts/env';
import { compareLedgerEntries, erasureLedgerObjectKey, type ErasureLedgerEntry, ErasureLedgerEntrySchema, formatLedgerHash } from '@waggle/contracts/ledger';
import type { ErasureLedgerPort } from '@waggle/contracts/ports';
import { decodeKey32, UuidSchema } from '@waggle/contracts/primitives';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { mapLimit } from './concurrency';
import { GovernanceError } from './errors';
import { createLedgerStore, type LedgerEnv, type LedgerStore } from './ledger-store';

const ROOT = 'erasure/';
const ENTRY_KEY = /^erasure\/([0-9a-f-]{36})\/\d{4}\/\d{2}\/\d{2}\/(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z_[0-9a-f-]{36}\.json$/;
const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 1000;
const PARALLEL_READS = 8;

export interface ErasureLedgerPortDeps {
  /** The access keys exist in the worker only. Web hashes and checks but never appends (V3 §8 #1). */
  env: LedgerEnv;
  /** Replaces the configured backend. */
  store?: LedgerStore;
}

export function createErasureLedgerPort({ env, store: injected }: ErasureLedgerPortDeps): ErasureLedgerPort {
  let created = injected;
  // On first use, so that a runtime which only hashes needs no access to the storage.
  const store = () => (created ??= createLedgerStore(env));

  return {
    hashSubjectId: (orgId, namespace, externalSubjectId, kid = env.ERASURE_LEDGER_KEYS_JSON.active_kid) =>
      hashSubject(env.ERASURE_LEDGER_KEYS_JSON, kid, orgId, namespace, externalSubjectId),
    appendEntry: (entry) => append(store(), entry),
    listEntries: (params) => list(store(), params),
  };
}

function hashSubject(ring: HmacKeyring, kid: number, orgId: string, namespace: string, externalSubjectId: string): string {
  const entry = Object.hasOwn(ring.keys, String(kid)) ? ring.keys[String(kid)] : undefined;
  if (!entry) throw new GovernanceError('ledger_unknown_kid');
  const message = `waggle.erasure.v1\0${UuidSchema.parse(orgId).toLowerCase()}\0${namespace}\0${externalSubjectId}`;
  return formatLedgerHash(kid, createHmac('sha256', decodeKey32(entry.key_b64)).update(message, 'utf8').digest('hex'));
}

/** The hash under every key still in the ring, because a row keeps the key that was active when it was written. */
export function hashSubjectUnderAllKeys(ring: HmacKeyring, orgId: string, namespace: string, externalSubjectId: string): string[] {
  return Object.keys(ring.keys).map((kid) => hashSubject(ring, Number(kid), orgId, namespace, externalSubjectId));
}

/**
 * An entry id that follows from the erasure itself. A job that is repeated after a crash then writes the same
 * object again, which the store refuses, instead of recording one erasure twice.
 */
export function deterministicEntryId(entry: Pick<ErasureLedgerEntry, 'org_id' | 'subject_keyed_hash' | 'erased_at'>): string {
  const random = createHash('sha256').update(`waggle.erasure.entry.v1\0${entry.org_id.toLowerCase()}\0${entry.subject_keyed_hash}`, 'utf8').digest();
  return uuidv7({ msecs: Date.parse(entry.erased_at), random: random.subarray(0, 16) });
}

async function append(store: LedgerStore, input: Parameters<ErasureLedgerPort['appendEntry']>[0]): Promise<ErasureLedgerEntry> {
  // Milliseconds, as in the key: body and key must always sort the same way.
  const erasedAt = new Date(input.erased_at).toISOString();
  const entry = ErasureLedgerEntrySchema.parse({
    entry_id: input.entry_id ?? uuidv7({ msecs: Date.parse(erasedAt) }),
    erased_at: erasedAt,
    org_id: input.org_id.toLowerCase(),
    identity_namespace: input.identity_namespace,
    ledger_kid: input.ledger_kid,
    subject_keyed_hash: input.subject_keyed_hash,
    reason: input.reason,
  });
  const key = erasureLedgerObjectKey(entry);
  if ((await store.create(key, JSON.stringify(entry))) === 'exists') {
    const existing = await readEntry(store, key);
    if (existing.subject_keyed_hash !== entry.subject_keyed_hash) throw new GovernanceError('ledger_conflict');
  }
  return entry;
}

const CursorSchema = z.strictObject({ org: UuidSchema, token: z.string().nullable() });
type Cursor = z.infer<typeof CursorSchema>;

/**
 * One page of entries that were erased at or after `sinceIso`, sorted by time and entry id within an
 * organization. A page may be empty although more follow: only a null cursor ends the list.
 */
async function list(store: LedgerStore, { orgId, sinceIso, cursor, limit = DEFAULT_LIMIT }: Parameters<ErasureLedgerPort['listEntries']>[0]) {
  const since = Date.parse(sinceIso);
  if (Number.isNaN(since)) throw new RangeError('invalid timestamp');
  const only = orgId === undefined ? null : UuidSchema.parse(orgId).toLowerCase();
  const position = cursor ? decodeCursor(cursor) : await firstOrg(store, only, null);
  if (position === null) return { entries: [], nextCursor: null };
  if (only !== null && position.org !== only) throw new GovernanceError('ledger_invalid_cursor');

  const prefix = `${ROOT}${position.org}/`;
  const { keys, nextToken } = await store.list({
    prefix,
    pageToken: position.token,
    limit: Math.min(Math.max(limit, 1), MAX_LIMIT),
    startAfter: `${prefix}${dayFolder(since)}`,
  });
  const wanted = keys.filter((key) => {
    const erasedAt = erasedAtOf(key);
    if (erasedAt === null) console.warn('[ledger] an object under erasure/ is not a ledger entry');
    return erasedAt !== null && erasedAt >= since;
  });
  const entries = (await mapLimit(wanted, PARALLEL_READS, (key) => readEntry(store, key))).sort(compareLedgerEntries);
  const next = nextToken === null ? await firstOrg(store, only, position.org) : { org: position.org, token: nextToken };
  return { entries, nextCursor: next && encodeCursor(next) };
}

/** Where to start, or where to go on after an organization. The folders list suspended organizations as well. */
async function firstOrg(store: LedgerStore, only: string | null, after: string | null): Promise<Cursor | null> {
  if (only !== null) return after === null ? { org: only, token: null } : null;
  const orgs = (await store.listFolders(ROOT)).map((folder) => folder.slice(ROOT.length, -1)).filter((org) => UuidSchema.safeParse(org).success);
  const org = orgs.sort().find((candidate) => after === null || candidate > after);
  return org === undefined ? null : { org, token: null };
}

/** Sorts before every entry of that day and after every entry of an earlier one. */
function dayFolder(since: number): string {
  return `${new Date(Math.max(since, 0)).toISOString().slice(0, 10).replaceAll('-', '/')}/`;
}

function erasedAtOf(key: string): number | null {
  const [, , year, month, day, hour, minute, second, ms] = ENTRY_KEY.exec(key) ?? [];
  if (ms === undefined) return null;
  const erasedAt = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}.${ms}Z`);
  return Number.isNaN(erasedAt) ? null : erasedAt;
}

/** An entry that cannot be trusted stops the caller: skipping it could bring an erased person back. */
async function readEntry(store: LedgerStore, key: string): Promise<ErasureLedgerEntry> {
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await store.read(key)));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) throw new GovernanceError('ledger_corrupt_entry');
    throw error;
  }
  const parsed = ErasureLedgerEntrySchema.safeParse(body);
  if (!parsed.success || erasureLedgerObjectKey(parsed.data) !== key) throw new GovernanceError('ledger_corrupt_entry');
  return parsed.data;
}

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

function decodeCursor(text: string): Cursor {
  try {
    return CursorSchema.parse(JSON.parse(Buffer.from(text, 'base64url').toString('utf8')));
  } catch {
    throw new GovernanceError('ledger_invalid_cursor');
  }
}
