import { describe, expect, it } from 'vitest';
import { v7 as uuidv7 } from 'uuid';
import { assertScrubbed, createQuarantineStore, quarantineKey, QUARANTINE_HASHES_FIELD, scrubRecord } from './quarantine';
import { createMemoryBucket } from './testing/memory-bucket';

const ORG = '01940000-0000-7000-8000-00000000000a';
const HASH = `el_v1_${'a'.repeat(64)}`;
const OTHER_HASH = `el_v1_${'b'.repeat(64)}`;
const item = {
  event_id: uuidv7(), org_id: ORG, program_id: uuidv7(), host_id: uuidv7(), placement_ref_id: uuidv7(), ref_code: 'ABCDEFG', click_id: '0123456789ab',
  is_nurture: false, click_origin: 'edge_redirect', ref_integrity: 'signed_click', registry_status: 'verified', traffic_class: 'human', device_class: 'mobile',
  via_ref: null, carry: false, occurred_at: '2026-10-01T12:00:00Z',
};
const scrub = (raw: unknown) => scrubRecord(raw, (orgId, namespace, id) => (orgId === ORG && namespace === 'origin' && id === 'raw-subject' ? [HASH] : []));

describe('scrubRecord', () => {
  it('keeps the known fields of an edge item', () => expect(scrub(item)).toEqual(item));

  it('replaces subject ids at any depth by their keyed hashes', () => {
    const scrubbed = scrub({ ...item, payload: { identity_namespace: 'origin', external_subject_id: 'raw-subject', nested: { referrer_subject_id: 'raw-subject' } } });
    expect(scrubbed).toEqual({ ...item, unknown_field_count: 1, [QUARANTINE_HASHES_FIELD]: [HASH] });
  });

  it('drops the names and values of everything it does not know', () => {
    const scrubbed = JSON.stringify(scrub({ ...item, 'someone@example.invalid': 1, ref_code: 'someone@example.invalid', click_id: 'token-123', secret: 'hunter2' }));
    for (const leak of ['someone', 'token-123', 'hunter2', 'secret']) expect(scrubbed).not.toContain(leak);
    expect(JSON.parse(scrubbed)).toMatchObject({ invalid_fields: ['click_id', 'ref_code'], unknown_field_count: 2 });
  });

  it('does not take free text for a ref just because it is short', () => {
    expect(scrub({ ...item, ref_code: 'Jane Doe' })).toMatchObject({ invalid_fields: ['ref_code'] });
  });

  it.each([null, 'text', 5, ['a']])('keeps nothing of %j', (raw) => expect(scrub(raw)).toEqual({ unreadable: true }));
});

describe('assertScrubbed', () => {
  const record = { batch_id: uuidv7(), line: 1, error_class: 'invalid_schema', quarantined_at: '2026-10-01T12:00:00Z' };

  it('passes what scrubRecord returns and stops anything that still names a person', () => {
    expect(() => assertScrubbed({ ...record, record: scrub({ ...item, external_subject_id: 'raw-subject', identity_namespace: 'origin' }) })).not.toThrow();
    for (const unsafe of [{ a: { external_subject_id: 'x' } }, { note: 'mail someone@example.invalid' }, { 'someone@example.invalid': 1 }, { api_token: 'x' }]) {
      expect(() => assertScrubbed({ ...record, record: unsafe as never })).toThrow(expect.objectContaining({ code: 'unscrubbed_record' }));
    }
  });
});

describe('createQuarantineStore', () => {
  const put = (bucket: ReturnType<typeof createMemoryBucket>, day: string, line: number, hashes: string[]) => {
    const key = quarantineKey({ day, batchId: uuidv7(), line });
    bucket.put(key, JSON.stringify({ record: { [QUARANTINE_HASHES_FIELD]: hashes } }));
    return key;
  };

  it('deletes exactly the records of one subject', async () => {
    const bucket = createMemoryBucket();
    put(bucket, '2026-10-01', 1, [HASH]);
    put(bucket, '2026-11-01', 2, [OTHER_HASH, HASH]);
    const kept = put(bucket, '2026-10-01', 3, [OTHER_HASH]);
    bucket.put('dlq/2026/10/01/00/00/x.ndjson', HASH);
    expect(await createQuarantineStore(bucket).eraseSubject([HASH])).toEqual({ scanned: 3, deleted: 2 });
    expect(bucket.keys('quarantine/')).toEqual([kept]);
    expect(bucket.keys('dlq/')).toHaveLength(1);
  });

  it('deletes records after their last day and no other object', async () => {
    const bucket = createMemoryBucket();
    put(bucket, '2026-09-30', 1, []);
    const kept = put(bucket, '2026-10-01', 1, []);
    bucket.put('quarantine/readme.txt', 'x');
    expect(await createQuarantineStore(bucket).purge(new Date('2026-10-31T10:00:00Z'), 30)).toEqual({ deleted: 1 });
    expect(bucket.keys()).toEqual([kept, 'quarantine/readme.txt']);
  });

  it('refuses keys outside the prefix', () => {
    expect(() => quarantineKey({ day: '../../etc', batchId: uuidv7(), line: 1 })).toThrow(expect.objectContaining({ code: 'invalid_quarantine_key' }));
  });
});
