import type { SealedInput } from '@waggle/contracts/domain';
import type { Provenance } from '@waggle/contracts/enums';
import { describe, expect, it } from 'vitest';
import { createProvenanceFirewallPort, isTainted, sealedRollupChecksum } from './provenance-firewall';

const PROGRAM = '01940000-0000-7000-8001-000000000001';
const firewall = createProvenanceFirewallPort();
const input = (over: Partial<SealedInput> = {}): SealedInput => ({
  program_id: PROGRAM, metric_key: 'conversions', dimensions: { source: 'newsletter' }, value: 12, provenance: 'first_party', ...over,
});

describe('assertNoLinkedinTaint', () => {
  it('passes anything else and refuses one restricted source among many', () => {
    expect(() => firewall.assertNoLinkedinTaint(['first_party', 'platform_reported', 'estimated'])).not.toThrow();
    expect(() => firewall.assertNoLinkedinTaint(new Set<Provenance>(['first_party', 'linkedin_api']))).toThrow(expect.objectContaining({ code: 'linkedin_taint' }));
  });
});

describe('isTainted', () => {
  it.each([
    ['a column', { provenance: 'linkedin_api' }],
    ['an array of sources', { provenance: 'first_party', lineage: ['first_party', 'linkedin_api'] }],
    ['a joined list', { provenance: 'first_party', sources: 'first_party,linkedin_api' }],
    ['a nested object', { body: { rows: [{ meta: { from: 'linkedin_api' } }] } }],
    ['a serialized body', { body_json: '{"provenance":"linkedin_api"}' }],
    ['a property name', { counts: { linkedin_api: 3 } }],
    ['a map', { byProvenance: new Map([['linkedin_api', 3]]) }],
    ['a set', { sources: new Set(['linkedin_api']) }],
    ['another spelling', { provenance: 'LinkedIn_API' }],
  ])('finds the label in %s', (_, row) => expect(isTainted(row)).toBe(true));

  it('does not mistake a channel for the provider API, and ends on cycles and huge values', () => {
    expect(isTainted({ source_bucket: 'linkedin', note: 'not_linkedin_api_v2' })).toBe(false);
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(isTainted(cycle)).toBe(false);
    expect(isTainted(Array.from({ length: 200_000 }, () => 0))).toBe(true); // not searched to the end, so not trusted
  });
});

describe('buildSealedRollup', () => {
  it('gives the same checksum for the same numbers in any order', () => {
    const rows = [input(), input({ dimensions: { source: 'partners', stage: 'a' }, value: null }), input({ metric_key: 'edge_clicks', provenance: 'edge_measured' })];
    const sealed = firewall.buildSealedRollup(rows);
    const reordered = firewall.buildSealedRollup([rows[2]!, input({ dimensions: { stage: 'a', source: 'partners' }, value: null }), rows[0]!]);
    expect(reordered).toEqual(sealed);
    expect(sealed.checksum_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(sealedRollupChecksum(JSON.parse(JSON.stringify(sealed)) as typeof sealed)).toBe(sealed.checksum_sha256);
    expect(firewall.buildSealedRollup([...rows.slice(1), input({ value: 13 })]).checksum_sha256).not.toBe(sealed.checksum_sha256);
  });

  it('is labelled with its least direct source', () => {
    expect(firewall.buildSealedRollup([input(), input({ metric_key: 'a', provenance: 'client_supplied' })]).provenance).toBe('client_supplied');
    expect(firewall.buildSealedRollup([input(), input({ metric_key: 'a', provenance: 'edge_measured' })]).provenance).toBe('edge_measured');
  });

  it('refuses the whole rollup for one tainted input, also if it was labelled as something else', () => {
    expect(() => firewall.buildSealedRollup([input(), input({ metric_key: 'x', provenance: 'linkedin_api' })])).toThrow(expect.objectContaining({ code: 'linkedin_taint' }));
    const relabelled = { ...input({ metric_key: 'x' }), lineage: ['linkedin_api'] };
    expect(() => firewall.buildSealedRollup([input(), relabelled])).toThrow(expect.objectContaining({ code: 'linkedin_taint' }));
  });

  it.each(['platform_reported', 'estimated'] as const)('refuses %s, which rollup_sealed cannot hold either', (provenance) => {
    expect(() => firewall.buildSealedRollup([input({ provenance })])).toThrow(expect.objectContaining({ code: 'seal_unsealable_provenance' }));
  });

  it('refuses nothing, duplicates, foreign programs and numbers that are none', () => {
    expect(() => firewall.buildSealedRollup([])).toThrow(expect.objectContaining({ code: 'seal_empty' }));
    for (const bad of [input(), input({ metric_key: 'x', program_id: '01940000-0000-7000-8001-000000000002' }), input({ metric_key: 'x', value: Number.NaN }), input({ metric_key: '' })]) {
      expect(() => firewall.buildSealedRollup([input(), bad])).toThrow(expect.objectContaining({ code: 'seal_invalid_input' }));
    }
  });
});
