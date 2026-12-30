import { describe, expect, it } from 'vitest';
import { BUCKET_ID, costEntry, LINK_ID, PROGRAM_ID } from '../testing';
import { type CostTargets, targetName, uncostedBuckets } from './cost-entries';
import { costBody, costFields, type CostFields, EMPTY_COST, recordedMessage } from './cost-form';

const preset: CostFields = { ...EMPTY_COST, target_id: BUCKET_ID, period_start: '2026-10-01', period_end: '2026-10-31', cash: '120.50' };
const errorsOf = (values: CostFields) => {
  const read = costBody(PROGRAM_ID, values);
  return read.ok ? {} : read.errors;
};

describe('costBody', () => {
  it('leaves out what nobody entered', () => {
    expect(costBody(PROGRAM_ID, preset)).toEqual({
      ok: true,
      body: {
        program_id: PROGRAM_ID, scope_kind: 'source_bucket', source_bucket_id: BUCKET_ID, entry_kind: 'preset', period_start: '2026-10-01',
        period_end: '2026-10-31', cash_cents: 12_050, provenance: 'client_supplied',
      },
    });
  });

  it('asks for the cash amount, and never reads an empty field as zero', () => {
    expect(errorsOf({ ...preset, cash: '' })).toEqual({ cash: 'Enter an amount. Enter 0 only if nothing was paid.' });
    expect(costBody(PROGRAM_ID, { ...preset, cash: '0', in_kind: '0', labor_minutes: '0' })).toMatchObject({ body: { cash_cents: 0, in_kind_cents: 0, labor_minutes: 0 } });
    expect(errorsOf({ ...preset, cash: '1,000', in_kind: 'x', labor_rate: '-1', labor_minutes: '1.5' })).toMatchObject({
      cash: expect.any(String), in_kind: expect.any(String), labor_rate: expect.any(String), labor_minutes: expect.any(String),
    });
  });

  it.each([
    ['source_bucket', 'source_bucket_id'], ['placement_ref', 'placement_ref_id'], ['campaign', 'campaign_id'],
  ] as const)('names exactly one item for the scope %s', (scope_kind, field) => {
    const read = costBody(PROGRAM_ID, { ...preset, scope_kind });
    expect(read.ok ? Object.keys(read.body).filter((name) => name.endsWith('_id') && name !== 'program_id') : []).toEqual([field]);
    expect(errorsOf({ ...preset, scope_kind, target_id: '' })).toHaveProperty('target_id');
  });

  it('needs a drop key, and no item, for shared overhead', () => {
    const overhead = { ...preset, scope_kind: 'shared_overhead' as const, target_id: '' };
    expect(errorsOf(overhead)).toEqual({ drop_key: 'Shared overhead needs a drop key.' });
    expect(costBody(PROGRAM_ID, { ...overhead, drop_key: 'week-1' })).toMatchObject({ ok: true, body: { drop_key: 'week-1' } });
  });

  it('checks the period', () => {
    expect(errorsOf({ ...preset, period_start: '', period_end: '' })).toEqual({ period_start: 'Enter the first day.', period_end: 'Enter the last day.' });
    expect(errorsOf({ ...preset, period_end: '2026-09-30' })).toEqual({ period_end: 'The last day must not be before the first day.' });
  });

  it('says how an actual meets a preset only for the actual of a link', () => {
    const choice = { allocation_mode: 'carve_out' as const, replaces_preset: true };
    expect(costBody(PROGRAM_ID, { ...preset, ...choice, scope_kind: 'placement_ref', entry_kind: 'actual' })).toMatchObject({ body: choice });
    for (const other of [{ entry_kind: 'actual' as const }, { scope_kind: 'placement_ref' as const }]) {
      const read = costBody(PROGRAM_ID, { ...preset, ...choice, ...other });
      expect(read.ok && ('allocation_mode' in read.body || 'replaces_preset' in read.body)).toBe(false);
    }
  });
});

it('prefills a replacement with the item, kind and period that make it replace the old entry', () => {
  const entry = costEntry({ drop_key: 'week-1', labor_minutes: 90, labor_rate_cents_snapshot: 3000, in_kind_cents: 5, note: 'Printed' });
  expect(costBody(PROGRAM_ID, costFields(entry))).toEqual({
    ok: true,
    body: {
      program_id: PROGRAM_ID, scope_kind: 'source_bucket', source_bucket_id: BUCKET_ID, drop_key: 'week-1', entry_kind: 'preset', period_start: '2026-10-01',
      period_end: '2026-10-31', cash_cents: 12_050, labor_minutes: 90, labor_rate_cents: 3000, in_kind_cents: 5, provenance: 'client_supplied', note: 'Printed',
    },
  });
  // A person cannot vouch for a figure that a platform has reported.
  expect(costFields(costEntry({ provenance: 'platform_reported' })).provenance).toBe('client_supplied');
});

describe('cost entries', () => {
  const targets: CostTargets = {
    buckets: [{ id: BUCKET_ID, name: 'Posters' }, { id: 'b2', name: 'Email' }],
    campaigns: [],
    links: [{ id: LINK_ID, label: 'Door', source_bucket_id: BUCKET_ID }],
  };
  const ofLink = costEntry({ scope_kind: 'placement_ref', source_bucket_id: null, placement_ref_id: LINK_ID });

  it('lists a bucket as uncosted only while nothing is in force for it or its links', () => {
    const names = (entries: Parameters<typeof uncostedBuckets>[0]) => uncostedBuckets(entries, targets).map(({ name }) => name);
    expect(names([])).toEqual(['Posters', 'Email']);
    expect(names([costEntry()])).toEqual(['Email']);
    expect(names([costEntry({ cash_cents: 0, loaded_cents: 0 })])).toEqual(['Email']);
    expect(names([ofLink])).toEqual(['Email']);
    expect(names([costEntry({ status: 'superseded' })])).toEqual(['Posters', 'Email']);
  });

  it('falls back to the id of an item that is no longer listed', () => {
    expect([targetName(ofLink, targets), targetName({ ...ofLink, placement_ref_id: 'gone' }, targets)]).toEqual(['Door', 'gone']);
    expect(targetName(costEntry({ scope_kind: 'shared_overhead', source_bucket_id: null, drop_key: 'week-1' }), targets)).toBe('Shared overhead');
  });

  it('says how many entries were replaced', () => {
    expect([0, 1, 3].map(recordedMessage)).toEqual([
      'The cost was recorded. It replaced no earlier entry.',
      'The cost was recorded. It replaced 1 earlier entry, which stays in the history.',
      'The cost was recorded. It replaced 3 earlier entries, which stay in the history.',
    ]);
  });
});
