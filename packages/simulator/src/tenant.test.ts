import { isValidRef7 } from '@waggle/contracts';
import { assertProgramModeAllowed, assertStagesSupported } from '@waggle/connector-sdk';
import { describe, expect, it } from 'vitest';
import { loadTenant, originConfig, SIMULATED_TENANTS } from './tenant';

describe('loadTenant', () => {
  it.each(Object.values(SIMULATED_TENANTS))('%s is a consistent program with one goal', (key) => {
    const tenant = loadTenant(key);
    const { program, manifest, stages, placements, landing } = tenant;
    expect(stages.filter(({ isPrimaryGoal }) => isPrimaryGoal)).toHaveLength(1);
    expect(placements.length).toBeGreaterThan(0);
    expect(placements.every(({ refCode }) => isValidRef7(refCode))).toBe(true);
    expect(landing.allowedPathPrefixes).toContain(landing.defaultPath);
    expect(() => {
      assertStagesSupported(manifest, stages.map(({ key: stage, isRepeatable }) => ({ key: stage, is_repeatable: isRepeatable, is_decision_blind: false })));
      assertProgramModeAllowed(manifest, { privacy_mode: program.privacyMode, cookie_mode: program.cookieMode });
    }).not.toThrow();
  });

  it('reads the tenants that differ in what they can do', () => {
    const progress = loadTenant(SIMULATED_TENANTS.progressOrigin);
    expect(progress.stages.flatMap(({ sections }) => sections).length).toBeGreaterThan(1);
    expect(progress.manifest.supports_multi_touch).toBe(true);
    const repeat = loadTenant(SIMULATED_TENANTS.repeatConversions);
    expect(repeat.stages.every(({ isRepeatable, sections }) => isRepeatable && sections.length === 0)).toBe(true);
    expect(repeat.manifest.supports_multi_touch).toBe(false);
    expect(repeat.orgId).not.toBe(progress.orgId);
  });

  it('falls back to the database defaults for settings that a fixture leaves out', () => {
    expect(loadTenant(SIMULATED_TENANTS.hostCollision).program).toMatchObject({ privacyMode: 'M0', cookieMode: 'off', allowBareFallback: true });
  });
});

describe('originConfig', () => {
  it('takes identity and capabilities from the tenant and lets a test change the policy only', () => {
    const tenant = loadTenant(SIMULATED_TENANTS.progressOrigin);
    expect(originConfig(tenant)).toMatchObject({ orgId: tenant.orgId, programId: tenant.program.id, programKey: tenant.program.key, privacyMode: tenant.program.privacyMode });
    expect(originConfig(tenant, { privacyMode: 'M2', cookieMode: 'on' })).toEqual({ ...originConfig(tenant), privacyMode: 'M2', cookieMode: 'on' });
  });
});
