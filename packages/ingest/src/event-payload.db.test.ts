import { pgFailure } from '@waggle/db/testing/seed';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { v7 as uuidv7 } from 'uuid';
import { insertEvent, isEmailShaped, redactEmails } from './stored-event';
import { createIngestHarness, type IngestHarness, loadTenant, subjectId } from './testing/harness';

const demo = loadTenant('org_hive_demo');
const HASH = `el_v1_${'0'.repeat(64)}`;
let h: IngestHarness;

beforeAll(async () => {
  h = await createIngestHarness(inject('templateDatabase'), [demo]);
});
afterAll(() => h.close());

const store = (payload: unknown, occurredAt = '2026-10-01T00:00:00Z') =>
  pgFailure(h.sql(demo.orgId, `insert into event (org_id, occurred_at, id, event_id, event_type, schema_version, payload_json, provenance) values ($1, $2, $3, 'e', 'arrival', 1, $4, 'first_party')`,
    [demo.orgId, occurredAt, uuidv7(), JSON.stringify(payload)]));

const identifying: [string, unknown][] = [
  ['an external id', { external_subject_id: subjectId(1) }],
  ['a nested referrer id', { nested: [{ referrer_subject_id: 'x' }] }],
  ['a key version', { deep: { hmac_key_version: 1 } }],
  ['a ledger hash by name', { ledger_hash: null }],
  ['a ledger hash as a value', { list: ['x', `sha:${HASH}`] }],
  ['a ledger hash in capitals', { value: HASH.toUpperCase() }],
  ['an email', { note: 'write to someone@example.invalid' }],
  ['a percent-encoded email', { url: '/x?u=someone%40example.invalid' }],
];
const harmless: [string, unknown][] = [
  ['the erasure marker', { erased: true }],
  ['a handle', { source: '@handle on social', other: 'price%40' }],
  ['a hash of another kind', { value: `el_v1_${'0'.repeat(63)}`, digest: '0'.repeat(64) }],
  ['a name that only resembles a banned one', { ledger: 'a', hash_ledger: 'b', key_version: 2 }],
];

describe('event_payload_no_raw_identity (0040)', () => {
  it.each(identifying)('refuses %s', async (_name, payload) => {
    expect(await store(payload)).toEqual({ code: '23514', constraint: 'event_payload_no_raw_identity' });
  });

  it.each(harmless)('accepts %s', async (_name, payload) => {
    expect(await store(payload)).toEqual({ code: undefined, constraint: undefined });
  });

  it('guards every partition, including the default one', async () => {
    for (const month of ['2026-01-15T00:00:00Z', '2027-12-15T00:00:00Z', '2035-01-01T00:00:00Z']) {
      expect(await store({ hmac_key_version: 1 }, month)).toMatchObject({ code: '23514' });
    }
    const partitions = await h.sql(demo.orgId, `select count(*)::int as total, count(*) filter (where c.conname is not null)::int as guarded
      from pg_inherits i left join pg_constraint c on c.conrelid = i.inhrelid and c.conname = 'event_payload_no_raw_identity' and pg_get_constraintdef(c.oid) like '%ledger_hash%'
      where i.inhparent = 'public.event'::regclass`);
    expect(partitions).toEqual([{ total: 25, guarded: 25 }]);
  });
});

describe('the same rule in the application', () => {
  it('agrees with the database about addresses and hashes', async () => {
    for (const [name, payload] of identifying.slice(4)) {
      const insert = insertEvent({} as never, { orgId: demo.orgId, programId: demo.programId, connectorId: null, eventId: 'e', eventType: 'arrival', occurredAt: '2026-10-01T00:00:00Z', provenance: 'first_party', payload: payload as Record<string, unknown> });
      await expect(insert, name).rejects.toMatchObject({ reason: 'invalid_schema' });
    }
    for (const [, payload] of harmless) expect(isEmailShaped(JSON.stringify(payload))).toBe(false);
  });

  it('stays fast on hostile input', () => {
    const startedAt = performance.now();
    for (const text of ['a'.repeat(500_000), '@'.repeat(200_000), '%40'.repeat(100_000), `${'a'.repeat(200_000)}@${'b'.repeat(200_000)}`]) expect(isEmailShaped(text)).toBe(false);
    expect(performance.now() - startedAt).toBeLessThan(1000);
  });

  it('redacts addresses and keeps the words around them', () => {
    expect(redactEmails('a friend, someone@example.invalid')).toBe('a friend, [redacted]');
    expect(redactEmails('mailto:someone%40example.invalid now')).toBe('[redacted] now');
    expect(redactEmails('posters @ the library')).toBe('posters @ the library');
  });
});
