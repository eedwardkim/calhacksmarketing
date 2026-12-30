import { createHmac, randomBytes } from 'node:crypto';
import type { HmacKeyring } from '@waggle/contracts/env';
import { type ErasureLedgerEntry, ErasureLedgerEntrySchema, erasureLedgerObjectKey } from '@waggle/contracts/ledger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { v7 as uuidv7, version } from 'uuid';
import { createErasureLedgerPort, deterministicEntryId, hashSubjectUnderAllKeys } from './erasure-ledger';
import { createS3LedgerStore, type LedgerEnv } from './ledger-store';
import { createMemoryBucket } from './testing/memory-bucket';

const ORG_A = '01940000-0000-7000-8000-00000000000a';
const ORG_B = '01940000-0000-7000-8000-00000000000b';
const EPOCH = '1970-01-01T00:00:00Z';

const key = () => ({ key_b64: randomBytes(32).toString('base64'), valid_from: '2026-01-01T00:00:00Z', verify_until: null });
const ring: HmacKeyring = { active_kid: 2, keys: { 1: key(), 2: key() } };
const env: LedgerEnv = {
  ERASURE_LEDGER_KEYS_JSON: ring, ERASURE_LEDGER_BACKEND: 'r2_s3', ERASURE_LEDGER_AUTH_MODE: 's3_keys',
  ERASURE_LEDGER_BUCKET: 'ledger', ERASURE_LEDGER_ENDPOINT: 'https://ledger.example.invalid',
};
const setup = () => {
  const bucket = createMemoryBucket();
  return { bucket, ledger: createErasureLedgerPort({ env, store: createS3LedgerStore(bucket) }) };
};
type Ledger = ReturnType<typeof setup>['ledger'];

const entry = (ledger: Ledger, orgId: string, subject: string, erasedAt: string) => ({
  erased_at: erasedAt, org_id: orgId, identity_namespace: 'origin', ledger_kid: 2, subject_keyed_hash: ledger.hashSubjectId(orgId, 'origin', subject), reason: 'erased' as const,
});
async function all(ledger: Ledger, params: { orgId?: string; sinceIso?: string; limit?: number } = {}): Promise<ErasureLedgerEntry[]> {
  const found: ErasureLedgerEntry[] = [];
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<Ledger['listEntries']>> = await ledger.listEntries({ sinceIso: EPOCH, ...params, cursor });
    found.push(...page.entries);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return found;
}

afterEach(() => vi.restoreAllMocks());

describe('hashSubjectId', () => {
  it('is the keyed hash of V3 §5.4, over the lowercase organization id', () => {
    const { ledger } = setup();
    const mac = (kid: '1' | '2') => createHmac('sha256', Buffer.from(ring.keys[kid]!.key_b64, 'base64')).update(`waggle.erasure.v1\0${ORG_A}\0origin\0abc`).digest('hex');
    expect(ledger.hashSubjectId(ORG_A.toUpperCase(), 'origin', 'abc')).toBe(`el_v2_${mac('2')}`);
    expect(ledger.hashSubjectId(ORG_A, 'origin', 'abc', 1)).toBe(`el_v1_${mac('1')}`);
    expect(hashSubjectUnderAllKeys(ring, ORG_A, 'origin', 'abc')).toEqual([`el_v1_${mac('1')}`, `el_v2_${mac('2')}`]);
  });

  it('differs between organizations and namespaces, and refuses a key it does not have', () => {
    const { ledger } = setup();
    const hashes = [ledger.hashSubjectId(ORG_A, 'origin', 'abc'), ledger.hashSubjectId(ORG_B, 'origin', 'abc'), ledger.hashSubjectId(ORG_A, 'other', 'abc')];
    expect(new Set(hashes).size).toBe(3);
    expect(() => ledger.hashSubjectId(ORG_A, 'origin', 'abc', 9)).toThrow(expect.objectContaining({ code: 'ledger_unknown_kid' }));
  });

  it('needs no storage, which web does not have', () => {
    const ledger = createErasureLedgerPort({ env: { ...env, ERASURE_LEDGER_BACKEND: 'azure_blob' } });
    expect(ledger.hashSubjectId(ORG_A, 'origin', 'abc')).toMatch(/^el_v2_/);
  });
});

describe('appendEntry', () => {
  it('writes one object, named by time and UUIDv7, with exactly the fields of V3 §3.A', async () => {
    const { bucket, ledger } = setup();
    const written = await ledger.appendEntry(entry(ledger, ORG_A, 'abc', '2026-10-01T12:34:56.789Z'));
    expect(bucket.keys()).toEqual([`erasure/${ORG_A}/2026/10/01/20261001T123456789Z_${written.entry_id}.json`]);
    expect(version(written.entry_id)).toBe(7);
    const body = JSON.parse(bucket.text(bucket.keys()[0]!)) as Record<string, unknown>;
    expect(ErasureLedgerEntrySchema.parse(body)).toEqual(written);
    expect(Object.keys(body).sort()).toEqual(['entry_id', 'erased_at', 'identity_namespace', 'ledger_kid', 'org_id', 'reason', 'subject_keyed_hash']);
    expect(bucket.dump()).not.toContain('"abc"');
  });

  it('writes nothing twice when a job is repeated, and never replaces an entry', async () => {
    const { bucket, ledger } = setup();
    const first = entry(ledger, ORG_A, 'abc', '2026-10-01T12:34:56.789Z');
    const entry_id = deterministicEntryId(first);
    await ledger.appendEntry({ ...first, entry_id });
    expect(deterministicEntryId({ ...first })).toBe(entry_id);
    await ledger.appendEntry({ ...first, entry_id });
    expect(bucket.keys()).toHaveLength(1);
    const other = entry(ledger, ORG_A, 'someone-else', first.erased_at);
    await expect(ledger.appendEntry({ ...other, entry_id })).rejects.toMatchObject({ code: 'ledger_conflict' });
    expect(bucket.text(bucket.keys()[0]!)).toContain(first.subject_keyed_hash);
  });

  it('derives ids that are UUIDv7 of the erasure time and differ per subject', () => {
    const { ledger } = setup();
    const a = entry(ledger, ORG_A, 'a', '2026-10-01T00:00:00.000Z');
    const ids = [deterministicEntryId(a), deterministicEntryId(entry(ledger, ORG_A, 'b', a.erased_at)), deterministicEntryId({ ...a, org_id: ORG_B })];
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) {
      expect(version(id)).toBe(7);
      expect(Number.parseInt(id.replace('-', '').slice(0, 12), 16)).toBe(Date.parse(a.erased_at));
    }
  });
});

describe('listEntries', () => {
  it('pages through every organization and returns each entry once, oldest first', async () => {
    const { ledger } = setup();
    for (let i = 0; i < 7; i += 1) {
      for (const org of [ORG_A, ORG_B]) await ledger.appendEntry(entry(ledger, org, `s${i}`, new Date(Date.UTC(2026, 9, 7 - i)).toISOString()));
    }
    const found = await all(ledger, { limit: 3 });
    expect(found).toHaveLength(14);
    expect(new Set(found.map((item) => item.entry_id)).size).toBe(14);
    for (const org of [ORG_A, ORG_B]) {
      const times = found.filter((item) => item.org_id === org).map((item) => item.erased_at);
      expect(times).toEqual([...times].sort());
    }
    expect((await all(ledger, { orgId: ORG_B })).every((item) => item.org_id === ORG_B)).toBe(true);
    expect(await all(ledger, { orgId: '01940000-0000-7000-8000-0000000000cc' })).toEqual([]);
    expect(await all(setup().ledger)).toEqual([]);
  });

  it('starts exactly at sinceIso, also within a day', async () => {
    const { ledger } = setup();
    for (const time of ['2026-09-30T23:59:59.999Z', '2026-10-01T11:59:59.999Z', '2026-10-01T12:00:00.000Z', '2026-10-02T00:00:00.000Z']) {
      await ledger.appendEntry(entry(ledger, ORG_A, time, time));
    }
    expect((await all(ledger, { sinceIso: '2026-10-01T12:00:00Z' })).map((item) => item.erased_at)).toEqual(['2026-10-01T12:00:00.000Z', '2026-10-02T00:00:00.000Z']);
  });

  it('stops at an entry it cannot trust instead of leaving somebody out', async () => {
    const { bucket, ledger } = setup();
    const written = await ledger.appendEntry(entry(ledger, ORG_A, 'abc', '2026-10-01T00:00:00.000Z'));
    const objectKey = erasureLedgerObjectKey(written);
    for (const body of ['{', '{}', JSON.stringify({ ...written, org_id: ORG_B }), JSON.stringify({ ...written, entry_id: uuidv7() })]) {
      bucket.put(objectKey, body);
      await expect(all(ledger)).rejects.toMatchObject({ code: 'ledger_corrupt_entry' });
    }
  });

  it('reports foreign objects and refuses foreign cursors', async () => {
    const { bucket, ledger } = setup();
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    bucket.put(`erasure/${ORG_A}/readme.txt`, 'hello');
    expect(await all(ledger)).toEqual([]);
    expect(warning).toHaveBeenCalledOnce();
    for (const cursor of ['nonsense', Buffer.from('{"org":"x","token":null}').toString('base64url')]) {
      await expect(ledger.listEntries({ sinceIso: EPOCH, cursor })).rejects.toMatchObject({ code: 'ledger_invalid_cursor' });
    }
    const ofA = Buffer.from(JSON.stringify({ org: ORG_A, token: null })).toString('base64url');
    await expect(ledger.listEntries({ orgId: ORG_B, sinceIso: EPOCH, cursor: ofA })).rejects.toMatchObject({ code: 'ledger_invalid_cursor' });
    await expect(ledger.listEntries({ sinceIso: 'yesterday' })).rejects.toThrow(RangeError);
  });
});
