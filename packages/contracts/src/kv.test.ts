import { describe, expect, it } from 'vitest';
import {
  EdgeBindingKvValueSchema,
  EdgeHostKvValueSchema,
  ProgramStateKvValueSchema,
  kvBindingKey,
  kvHostKey,
  kvProgramStateKey,
  normalizeBindingCode,
  normalizeHostname,
  shouldWriteKv,
} from './kv';

const ID = '01940000-0000-7000-8000-00000000000a';
const target = { destination_url: 'https://origin.example.invalid/apply' };
const binding = {
  v: 1,
  org_id: ID,
  program_id: ID,
  placement_ref_id: ID,
  ref_code: '7K3QXMT',
  is_nurture: false,
  status: 'active',
  retired_at: null,
  fallback_url: null,
  schedule: { pre_open: target, open: target, closed: target, event_live: target, post_event: target },
};
const withUrl = (destination_url: string) => ({ ...binding, schedule: { ...binding.schedule, open: { destination_url } } });

describe('edge KV keys', () => {
  it('normalizes hostnames to lowercase punycode without a trailing dot', () => {
    expect(kvHostKey('Go.Example.Invalid.')).toBe('h:go.example.invalid');
    expect(kvHostKey('b\u00fccher.example.invalid')).toBe('h:xn--bcher-kva.example.invalid');
    for (const hostname of ['', 'a/b', 'user@host', 'host:8080', 'a b']) expect(() => kvHostKey(hostname)).toThrow(RangeError);
    // Empty labels, including one behind an ideographic full stop, which the URL parser turns into a dot.
    for (const hostname of ['.', '..', 'go.example.invalid..', 'go..example.invalid', '.go.example.invalid', 'go.example.invalid\u3002']) {
      expect(() => normalizeHostname(hostname), hostname).toThrow(RangeError);
    }
  });

  it('accepts only normalized binding codes', () => {
    expect(kvBindingKey(ID.toUpperCase(), '7K3QXMT')).toBe(`b:${ID}:7K3QXMT`);
    expect(kvBindingKey(ID, 'acme/spring')).toBe(`b:${ID}:acme/spring`);
    expect(kvBindingKey(ID, normalizeBindingCode('7k3qxmt'))).toBe(`b:${ID}:7K3QXMT`);
    expect(kvBindingKey(ID, normalizeBindingCode('Acme/Spring'))).toBe(`b:${ID}:acme/spring`);
    for (const code of ['Acme/Spring', '7K3QXM0', 'a/b/c', '/a', '']) expect(() => kvBindingKey(ID, code)).toThrow(RangeError);
  });

  it('builds program state keys', () => {
    expect(kvProgramStateKey(ID)).toBe(`ps:${ID}`);
  });
});

describe('edge KV values', () => {
  it('accepts the three frozen shapes and rejects extra fields', () => {
    const host = { v: 1, host_id: ID, org_id: null, status: 'active' };
    const state = { v: 1, state: 'open', fallback_url: null, updated_at: '2026-10-01T00:00:00Z' };
    for (const [schema, value] of [
      [EdgeHostKvValueSchema, host],
      [EdgeBindingKvValueSchema, binding],
      [ProgramStateKvValueSchema, state],
    ] as const) {
      expect(schema.safeParse(value).success).toBe(true);
      expect(schema.safeParse({ ...value, key_b64: 'x' }).success).toBe(false);
    }
  });

  it('requires a destination for every program state', () => {
    const { open: _omitted, ...schedule } = binding.schedule;
    expect(EdgeBindingKvValueSchema.safeParse({ ...binding, schedule }).success).toBe(false);
  });

  it('allows plain https destinations only', () => {
    expect(EdgeBindingKvValueSchema.safeParse(withUrl('https://origin.example.invalid/a?b=c')).success).toBe(true);
    for (const url of [
      'http://origin.example.invalid/',
      ['https://user', 'origin.example.invalid/'].join('@'),
      'https://origin.example.invalid:8443/',
      'https://origin.example.invalid/\n',
      ['java', 'script:alert(1)'].join(''),
      '/relative',
    ]) {
      expect(EdgeBindingKvValueSchema.safeParse(withUrl(url)).success, url).toBe(false);
    }
  });

  it('writes only newer versions', () => {
    expect(shouldWriteKv(null, { v: 1 })).toBe(true);
    expect(shouldWriteKv({ v: 1 }, { v: 2 })).toBe(true);
    expect(shouldWriteKv({ v: 2 }, { v: 2 })).toBe(false);
    expect(shouldWriteKv({ v: 3 }, { v: 2 })).toBe(false);
  });
});
