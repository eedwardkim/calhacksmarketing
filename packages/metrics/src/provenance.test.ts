import type { Provenance, SuppressedRow, SuppressedTable } from '@waggle/contracts';
import { describe, expect, it } from 'vitest';
import { collectSealedInputs } from './provenance';

const PROGRAM = '01940000-0000-7000-8000-000000000001';

const visible = (row_key: string, provenance: Provenance[]): SuppressedRow => ({
  suppressed: false,
  row_key,
  label: row_key,
  sample_n: 40,
  metrics: { goals: 12, rate: null },
  provenance,
});
const hidden = (row_key: string, provenance: Provenance[]): SuppressedRow => ({
  suppressed: true,
  reason: 'small_sample',
  row_key,
  label: row_key,
  sample_n: null,
  metrics: { goals: null, rate: null },
  provenance,
});
const table = (rows: SuppressedRow[], total: SuppressedRow | null = null): SuppressedTable => ({
  dimension: 'source_bucket',
  metric_keys: ['goals', 'rate'],
  min_n: 10,
  rows,
  total,
});
const allow = () => undefined;

describe('collectSealedInputs', () => {
  it('returns one input per row and metric, with null for hidden values', () => {
    const inputs = collectSealedInputs({
      program_id: PROGRAM,
      table: table([visible('flyers', ['first_party']), hidden('posters', ['edge_measured'])], visible('total', ['first_party'])),
      assertNoLinkedinTaint: allow,
    });
    const input = (row_key: string, metric_key: string, value: number | null, provenance: Provenance) => ({
      program_id: PROGRAM,
      metric_key,
      dimensions: { source_bucket: row_key },
      value,
      provenance,
    });
    expect(inputs).toEqual([
      input('flyers', 'goals', 12, 'first_party'),
      input('flyers', 'rate', null, 'first_party'),
      input('posters', 'goals', null, 'edge_measured'),
      input('posters', 'rate', null, 'edge_measured'),
    ]);
  });

  it('labels a row with its least direct source', () => {
    const order: Provenance[] = [
      'first_party',
      'edge_measured',
      'origin_measured',
      'client_supplied',
      'linkedin_api',
      'platform_reported',
      'estimated',
    ];
    const labelled = order.map(
      (_source, i) =>
        collectSealedInputs({
          program_id: PROGRAM,
          table: table([visible('flyers', order.slice(0, i + 1))]),
          assertNoLinkedinTaint: allow,
        })[0]?.provenance,
    );
    expect(labelled).toEqual(order);
  });

  it('shows the firewall every provenance, hidden rows and the total included', () => {
    const seen: Provenance[] = [];
    collectSealedInputs({
      program_id: PROGRAM,
      table: table(
        [visible('flyers', ['first_party', 'edge_measured']), hidden('posters', ['client_supplied'])],
        hidden('total', ['origin_measured']),
      ),
      assertNoLinkedinTaint: (provenances) => void seen.push(...provenances),
    });
    expect(seen).toEqual(['first_party', 'edge_measured', 'client_supplied', 'origin_measured']);
  });

  it.each([
    ['a hidden row', table([visible('flyers', ['first_party']), hidden('posters', ['linkedin_api'])])],
    ['the total', table([visible('flyers', ['first_party'])], hidden('total', ['linkedin_api']))],
  ])('returns nothing when the firewall rejects %s', (_name, tainted) => {
    const collect = () =>
      collectSealedInputs({
        program_id: PROGRAM,
        table: tainted,
        assertNoLinkedinTaint: (provenances) => {
          if ([...provenances].includes('linkedin_api')) throw new Error('tainted');
        },
      });
    expect(collect).toThrow('tainted');
  });

  it('refuses a row without provenance', () => {
    expect(() =>
      collectSealedInputs({ program_id: PROGRAM, table: table([visible('flyers', [])]), assertNoLinkedinTaint: allow }),
    ).toThrow(RangeError);
  });
});
