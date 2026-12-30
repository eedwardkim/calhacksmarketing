import { describe, expect, it } from 'vitest';
import { summarizePayload } from './cycle-seal';

const value = (overrides: Record<string, unknown> = {}) => ({
  program_id: '01940000-0000-7000-8002-000000000001', metric_key: 'credit_micros', dimensions: { source_bucket: 'a' }, value: 5,
  provenance: 'first_party', ...overrides,
});

describe('summarizePayload', () => {
  it('counts the values of each metric and those withheld, without adding them up', () => {
    const rows = [value(), value({ value: null }), value({ value: 0 }), value({ metric_key: 'loaded_cents', dimensions: {} })];
    expect(summarizePayload({ rows })).toEqual([
      { metric_key: 'credit_micros', dimensions: ['source_bucket'], values: 3, withheld: 1 },
      { metric_key: 'loaded_cents', dimensions: [], values: 1, withheld: 0 },
    ]);
  });

  it.each([
    ['provider data', { rows: [value(), value({ provenance: 'linkedin_api' })] }],
    ['an estimate', { rows: [value({ provenance: 'estimated' })] }],
    ['another shape', { totals: 4 }],
    ['nothing', null],
  ])('refuses the whole payload for %s', (_name, payload) => {
    expect(summarizePayload(payload)).toBeNull();
  });
});
