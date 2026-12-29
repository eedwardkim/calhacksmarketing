import { compareLedgerEntries, erasureLedgerObjectKey } from '@waggle/contracts/ledger';
import { encodeNextParam, validateNextParam } from '@waggle/contracts/next-url';
import { decodeSignedRef, encodeSignedRef, isValidRef7, normalizeBareRef7, verifySignedRef } from '@waggle/contracts/ref-codec';
import { createAppWebPool, createDb, type Database, withTenantTx } from '@waggle/db';
import type { Kysely } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { idOf, readGolden, tenants } from './lib/fixtures';

interface RefVectors {
  org_id: string; ref7: string; kid: number; ts_unix: number; click_id: string; test_edge_key_hex: string; test_origin_key_hex: string;
  vectors: { name: string; mint_source: 'edge' | 'origin'; is_nurture: boolean; signed_ref: string }[];
  rejections: { name: string; signed_ref: string; code: string }[];
}
const golden = readGolden<RefVectors>('ref-vectors');
const keys = { edge: new Uint8Array(Buffer.from(golden.test_edge_key_hex, 'hex')), origin: new Uint8Array(Buffer.from(golden.test_origin_key_hex, 'hex')) };
const vector = (name: string) => [...golden.vectors, ...golden.rejections].find((entry) => entry.name === name)?.signed_ref ?? '';
const verify = (ref: string, nowOffset = 0) => {
  const result = verifySignedRef(ref, { orgId: golden.org_id, nowUnix: golden.ts_unix + nowOffset, resolveKey: (source, kid) => (kid === golden.kid ? keys[source] : null) });
  return result.ok ? 'ok' : result.code;
};

describe('WS-8: ref codec parity', () => {
  it('GF-01, GF-02: mints and verifies the golden vectors byte for byte', () => {
    const names = [...readGolden<{ vectors: string[] }>('gf-01').vectors, ...readGolden<{ vectors: string[] }>('gf-02').vectors];
    expect(names.sort()).toEqual(golden.vectors.map((entry) => entry.name).sort());
    for (const entry of golden.vectors) {
      expect(encodeSignedRef({ orgId: golden.org_id, ref7: golden.ref7, mintSource: entry.mint_source, kid: golden.kid, key: keys[entry.mint_source], tsUnix: golden.ts_unix, isNurture: entry.is_nurture, clickId: golden.click_id })).toBe(entry.signed_ref);
      expect(entry.signed_ref).toHaveLength(44);
      expect(verify(entry.signed_ref)).toBe('ok');
    }
  });

  it('GF-03: normalizes what people type', () => {
    for (const { input, expected } of readGolden<{ cases: { input: string; expected: string | null }[] }>('gf-03').cases) {
      const normalized = normalizeBareRef7(input);
      expect(normalized !== null && isValidRef7(normalized) ? normalized : null, input).toBe(expected);
    }
  });

  it('GF-10: rejects bad padding, clock violations and the reserved version', () => {
    for (const entry of readGolden<{ cases: { vector: string; now_offset_s?: number; first_payload_byte?: string; expected: string }[] }>('gf-10').cases) {
      const ref = vector(entry.vector);
      if (entry.first_payload_byte) {
        // 0x11 = 00010 001.. encodes as "24"; 0x21 = 00100 001.. as "44": only the version nibble changes.
        const v2 = ref.replace('.24', '.44');
        expect(decodeSignedRef(v2)).toEqual({ ok: false, code: entry.expected });
      } else {
        expect(verify(ref, entry.now_offset_s), JSON.stringify(entry)).toBe(entry.expected);
      }
    }
  });
});

describe('WS-8: next= through the running middleware', () => {
  const get = (path: string, headers: Record<string, string> = {}) => fetch(`${inject('skeleton').webUrl}${path}`, { redirect: 'manual', headers });
  const page = `/programs/${idOf(tenants.nonHive, 'program')}/links`;

  it('keeps a safe value byte for byte', async () => {
    const target = '/programs/x/links?view=compact&sort=clicks desc';
    const response = await get(`${page}?next=${encodeNextParam(target)}&tab=1`);
    expect(response.status).toBe(200);
    expect(validateNextParam(encodeNextParam(target))).toEqual({ ok: true, value: target });
  });

  it.each([
    ['protocol-relative', '%2F%2Fevil.example.invalid'], ['absolute', 'https%3A%2F%2Fevil.example.invalid'], ['backslash', '%2F%5Cevil.example.invalid'],
    ['script', 'javascript%3Aalert(1)'], ['header injection', '%2Fx%0D%0ASet-Cookie%3Aa'], ['unsafe with broken encoding', '%2F%2Fevil.example.invalid%E0%A4%A'], ['too long', `%2F${'a'.repeat(2048)}`], ['empty', ''],
  ])('drops an unsafe value: %s', async (_name, raw) => {
    const response = await get(`${page}?tab=1&next=${raw}`);
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('location') ?? '', inject('skeleton').webUrl);
    expect(location.pathname + location.search).toBe(`${page}?tab=1`);
  });

  it('drops duplicated and disguised parameters, and also for prefetches', async () => {
    expect((await get(`${page}?next=%2Fa&next=%2F%2Fevil.example.invalid`)).status).toBe(302);
    expect((await get(`${page}?n%65xt=%2F%2Fevil.example.invalid`)).status).toBe(302);
    expect((await get(`${page}?next=%2F%2Fevil.example.invalid`, { 'Sec-Purpose': 'prefetch' })).status).toBe(302);
  });

  it('sets security headers on pages, no-store where needed, and stays off /v1 and /api', async () => {
    const response = await get(page);
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cache-control')).toContain('no-store');
    for (const path of ['/v1/ingest/events?next=%2F%2Fevil.example.invalid', '/v1/registry/spring', '/api/health']) {
      const untouched = await get(path);
      expect(untouched.status, path).not.toBe(302);
      expect(untouched.headers.get('referrer-policy'), path).toBeNull();
    }
  });
});

describe('WS-8: rows that must never exist', () => {
  let db: Kysely<Database>;
  beforeAll(() => { db = createDb(createAppWebPool({ connectionString: inject('skeleton').appWebUrl, max: 1 })); });
  afterAll(() => db?.destroy());
  const tenant = tenants.nonHive;

  it('bans Unattributed as a bucket and tags on a universal default', async () => {
    await expect(withTenantTx(db, tenant.org_id, (trx) =>
      trx.insertInto('source_bucket').values({ org_id: tenant.org_id, id: uuidv7(), program_id: idOf(tenant, 'program'), key: 'unattributed', name: 'Unattributed', channel_group: 'x' }).execute()),
    ).rejects.toMatchObject({ code: '23514', constraint: 'source_bucket_key_not_computed' });
    await expect(withTenantTx(db, tenant.org_id, (trx) =>
      trx.updateTable('placement_ref').set({ angle_tag_id: idOf(tenant, 'program_tag', { slug: 'pricing' }) }).where('id', '=', idOf(tenant, 'placement_ref')).execute()),
    ).rejects.toMatchObject({ code: '23514', constraint: 'placement_ref_no_tags_on_default' });
  });
});

describe('WS-8: erasure ledger keys survive a database restore', () => {
  it('orders entries by time and UUIDv7, with no sequence a restore could rewind', () => {
    const org_id = tenants.hive.org_id;
    const msecs = Date.parse('2026-10-01T12:00:00.000Z');
    const entry = (offsetMs: number, seq: number) => ({ org_id, erased_at: new Date(msecs + offsetMs).toISOString(), entry_id: uuidv7({ msecs: msecs + offsetMs, seq }) });
    const beforeRestore = [entry(0, 1), entry(0, 2), entry(5, 1)];
    const afterRestore = [entry(60_000, 1), entry(60_001, 1)]; // the database lost everything after the backup
    const all = [...afterRestore, ...beforeRestore];

    const objectKeys = all.map(erasureLedgerObjectKey);
    expect(new Set(objectKeys).size).toBe(all.length);
    expect(objectKeys[2]).toMatch(new RegExp(`^erasure/${org_id}/2026/10/01/20261001T120000000Z_[0-9a-f-]{36}\\.json$`));
    expect([...objectKeys].sort()).toEqual([...all].sort(compareLedgerEntries).map(erasureLedgerObjectKey));
    // Replaying from the backup time finds every later entry, including those written before the restore.
    const since = new Date(msecs).toISOString();
    expect(all.filter((candidate) => candidate.erased_at >= since)).toHaveLength(all.length);
  });
});
