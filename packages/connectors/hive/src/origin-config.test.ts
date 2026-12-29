import { describe, expect, it } from 'vitest';
import tenant from '../../../../infra/fixtures/golden/org_hive_demo.json';
import { hiveConnector } from './index';
import { hiveOriginConfig, type HiveProgramPolicy } from './origin-config';

const policy: HiveProgramPolicy = {
  orgId: tenant.org_id,
  programId: '01940000-0000-7000-8002-000000000001',
  programKey: 'spring-launch',
  identityNamespace: 'origin',
  privacyMode: 'M2',
  cookieMode: 'consent_gated',
};

describe('hiveOriginConfig', () => {
  it('joins the manifest of the connector with the policy of the program', () => {
    expect(hiveOriginConfig(policy)).toEqual({ ...policy, allowBareFallback: true, manifest: hiveConnector.manifest });
    expect(hiveOriginConfig({ ...policy, allowBareFallback: false }).allowBareFallback).toBe(false);
  });

  it('declares what the connection of the seeded tenant stores', () => {
    const connections = tenant.tables.flatMap(({ table, rows }) => (table === 'connection' ? (rows as object[]) : []));
    expect(connections).toEqual([
      expect.objectContaining({ connector_type: hiveConnector.connectorType, capability_manifest_json: hiveOriginConfig(policy).manifest }),
    ]);
  });

  it.each([
    ['M0', 'off', true], ['M0', 'on', false], ['M1', 'off', true], ['M1', 'consent_gated', false],
    ['M2', 'off', false], ['M2', 'consent_gated', true], ['M2', 'on', true],
  ] as const)('privacy mode %s with cookie mode %s: %s', (privacyMode, cookieMode, isValid) => {
    const build = () => hiveOriginConfig({ ...policy, privacyMode, cookieMode });
    if (isValid) expect(build()).toMatchObject({ privacyMode, cookieMode });
    else expect(build).toThrow('cookie_mode_contradicts_privacy_mode');
  });

  it.each([
    ['an organization slug', { orgId: 'demo' }],
    ['a namespace with capitals', { identityNamespace: 'Origin' }],
    ['an empty program key', { programKey: '' }],
    ['an unknown setting', { cookies: true }],
  ])('refuses %s', (_name, change) => {
    expect(() => hiveOriginConfig({ ...policy, ...change })).toThrow();
  });
});
