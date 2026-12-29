import * as fc from 'fast-check';
import { v7 as uuidv7 } from 'uuid';
import { describe, expect, it } from 'vitest';
import { ErasureLedgerEntrySchema, compareLedgerEntries, erasureLedgerObjectKey, formatLedgerHash } from './ledger';

const ORG = '01940000-0000-7000-8000-000000000001';
const ENTRY = '01940000-0000-7000-8000-000000000002';
const MAC = 'ab'.repeat(32);

const entry = {
  entry_id: ENTRY,
  erased_at: '2026-03-04T05:06:07.089Z',
  org_id: ORG,
  identity_namespace: 'origin.users',
  ledger_kid: 1,
  subject_keyed_hash: `el_v1_${MAC}`,
  reason: 'erased',
};
const ok = (overrides: object) => ErasureLedgerEntrySchema.safeParse({ ...entry, ...overrides }).success;

describe('erasure ledger', () => {
  it('builds the object key from the UTC time and entry id', () => {
    expect(erasureLedgerObjectKey(entry)).toBe(`erasure/${ORG}/2026/03/04/20260304T050607089Z_${ENTRY}.json`);
    expect(erasureLedgerObjectKey({ ...entry, erased_at: '2026-03-04T05:06:07Z' })).toContain('/20260304T050607000Z_');
  });

  it('accepts erased entries only, with a hash that names its own key', () => {
    expect(ok({})).toBe(true);
    expect(ok({ reason: 'opt_out' })).toBe(false);
    expect(ok({ ledger_kid: 2 })).toBe(false);
    expect(ok({ external_subject_id: 'x' })).toBe(false);
    expect(ok({ [['ledger', 'seq'].join('_')]: 1 })).toBe(false);
  });

  it('formats keyed hashes', () => {
    expect(formatLedgerHash(1, MAC)).toBe(`el_v1_${MAC}`);
    expect(() => formatLedgerHash(256, MAC)).toThrow();
    expect(() => formatLedgerHash(1, MAC.toUpperCase())).toThrow();
  });

  it('sorts object keys in the same chronological order as the entries', () => {
    const arbTime = fc.integer({ min: Date.parse('2026-01-01T00:00:00Z'), max: Date.parse('2030-01-01T00:00:00Z') });
    fc.assert(
      fc.property(fc.array(arbTime, { minLength: 2, maxLength: 10 }), (times) => {
        // A repeated time exercises the entry_id tie-break.
        const entries = [...times, ...times.slice(0, 1)].map((time) => ({
          org_id: ORG,
          entry_id: uuidv7(),
          erased_at: new Date(time).toISOString(),
        }));
        const byKey = entries.map(erasureLedgerObjectKey).sort();
        expect([...entries].sort(compareLedgerEntries).map(erasureLedgerObjectKey)).toEqual(byKey);
        expect(new Set(byKey).size).toBe(entries.length);
      }),
      { numRuns: 200 },
    );
    expect(compareLedgerEntries(entry, entry)).toBe(0);
  });
});
