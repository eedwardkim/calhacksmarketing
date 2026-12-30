import { CookieModeSchema, DATA_PROVENANCE_CLASSES, PrivacyModeSchema } from '@waggle/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import conversionOrigin from '../../../infra/fixtures/golden/org_hive_demo.json';
import genericWebhook from '../../../infra/fixtures/golden/org_non_hive.json';
import {
  forcesM0,
  assertProgramModeAllowed,
  assertStagesSupported,
  ConnectorRuleError,
  DISABLED_MANIFEST,
  isConversionManifest,
  lockProgramMode,
  readStoredManifest,
  requiresProgramBinding,
  type ConnectorRuleErrorCode,
  type FrozenConnectorManifest,
  type ProgramMode,
  type StageCapabilityNeeds,
} from './index';

interface Fixture {
  fixture: string;
  tables: readonly { table: string; rows: readonly object[] }[];
}

function rows<T>(fixture: Fixture, table: string, schema: z.ZodType<T>): T[] {
  const found = fixture.tables.filter((entry) => entry.table === table).flatMap((entry) => entry.rows);
  expect(found.length).toBeGreaterThan(0);
  return found.map((row) => schema.parse(row));
}

const ConnectionRow = z.object({ capability_manifest_json: z.unknown() });
const StageRow = z.object({ key: z.string(), is_decision_blind: z.boolean(), is_repeatable: z.boolean() });
// Column defaults of the program table, for rows that leave the mode out.
const ProgramRow = z.object({
  privacy_mode: PrivacyModeSchema.default('M0'),
  cookie_mode: CookieModeSchema.default('off'),
});

const conversion: FrozenConnectorManifest = { ...DISABLED_MANIFEST, data_provenance_class: 'client_supplied' };
const under18: FrozenConnectorManifest = { ...conversion, audience_age_policy: 'under_18_forced_m0' };
const plainStage: StageCapabilityNeeds = { key: 'signed_up', is_decision_blind: false, is_repeatable: false };
const blindStage: StageCapabilityNeeds = { ...plainStage, key: 'accepted', is_decision_blind: true };
const repeatableStage: StageCapabilityNeeds = { ...plainStage, key: 'purchased', is_repeatable: true };

function ruleError(run: () => void): ConnectorRuleErrorCode | undefined {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ConnectorRuleError);
    return (error as ConnectorRuleError).code;
  }
  return undefined;
}

describe.each<Fixture>([conversionOrigin, genericWebhook])('golden fixture $fixture', (fixture) => {
  const manifests = () =>
    rows(fixture, 'connection', ConnectionRow).map((row) => {
      const stored = readStoredManifest(row.capability_manifest_json);
      expect(stored).toEqual({ valid: true, manifest: row.capability_manifest_json });
      return stored.manifest;
    });

  it('declares conversion manifests that support every configured stage and program mode', () => {
    const stages = rows(fixture, 'program_stage', StageRow);
    const programs = rows(fixture, 'program', ProgramRow);
    for (const manifest of manifests()) {
      expect(isConversionManifest(manifest)).toBe(true);
      expect(requiresProgramBinding(manifest)).toBe(true);
      expect(ruleError(() => assertStagesSupported(manifest, stages))).toBeUndefined();
      for (const program of programs) {
        expect(ruleError(() => assertProgramModeAllowed(manifest, program))).toBeUndefined();
      }
    }
  });
});

describe('readStoredManifest', () => {
  const { supports_opt_out: _omitted, ...missingField } = DISABLED_MANIFEST;

  it.each<[string, unknown]>([
    ['null', null],
    ['undefined', undefined],
    ['an empty object', {}],
    ['an array', []],
    ['serialized JSON', JSON.stringify(conversion)],
    ['a string flag', { ...conversion, supports_edge_wrap: 'true' }],
    ['a missing field', missingField],
    ['an extra field', { ...conversion, supports_everything: true }],
    ['an unknown age policy', { ...conversion, audience_age_policy: 'anyone' }],
    ['a malformed retention rule', { ...conversion, required_retention_rules: [{ object_class: 'x' }] }],
  ])('grants nothing for %s', (_name, json) => {
    expect(readStoredManifest(json)).toEqual({ valid: false, manifest: DISABLED_MANIFEST });
  });

  it('returns a frozen copy of a valid manifest', () => {
    const json = { ...conversion, supports_edge_wrap: true };
    const { valid, manifest } = readStoredManifest(json);
    json.supports_edge_wrap = false;
    expect(valid).toBe(true);
    expect(manifest.supports_edge_wrap).toBe(true);
    expect(Object.isFrozen(manifest)).toBe(true);
  });
});

describe('DISABLED_MANIFEST', () => {
  it('is a valid manifest with every capability off, and cannot be changed', () => {
    expect(readStoredManifest(DISABLED_MANIFEST).valid).toBe(true);
    const flags = Object.entries(DISABLED_MANIFEST).filter(([name]) => name.startsWith('supports_'));
    expect(flags).toHaveLength(13);
    expect(flags.every(([, value]) => value === false)).toBe(true);
    expect(isConversionManifest(DISABLED_MANIFEST)).toBe(false);
    expect(requiresProgramBinding(DISABLED_MANIFEST)).toBe(false);
    expect(Object.isFrozen(DISABLED_MANIFEST)).toBe(true);
    expect(Object.isFrozen(DISABLED_MANIFEST.required_retention_rules)).toBe(true);
  });
});

describe('manifest predicates', () => {
  it('treats exactly the ingest provenances as conversion sources', () => {
    const conversionClasses = DATA_PROVENANCE_CLASSES.filter((data_provenance_class) =>
      isConversionManifest({ ...DISABLED_MANIFEST, data_provenance_class }),
    );
    expect(conversionClasses).toEqual(['first_party', 'origin_measured', 'client_supplied']);
  });

  it('requires a program for arrival logging and for edge wrapping, each on its own', () => {
    expect(requiresProgramBinding({ ...conversion, supports_arrival_logging: true })).toBe(true);
    expect(requiresProgramBinding({ ...conversion, supports_edge_wrap: true })).toBe(true);
    expect(requiresProgramBinding(conversion)).toBe(false);
  });
});

describe('assertStagesSupported', () => {
  it('requires the matching capability for each special stage', () => {
    const blind = { ...conversion, supports_decision_blindness: true };
    const repeat = { ...conversion, supports_repeat_conversions: true };
    expect(ruleError(() => assertStagesSupported(conversion, [plainStage]))).toBeUndefined();
    expect(ruleError(() => assertStagesSupported(blind, [plainStage, blindStage]))).toBeUndefined();
    expect(ruleError(() => assertStagesSupported(repeat, [plainStage, repeatableStage]))).toBeUndefined();
    expect(ruleError(() => assertStagesSupported(repeat, [plainStage, blindStage]))).toBe('decision_blindness_unsupported');
    expect(ruleError(() => assertStagesSupported(blind, [plainStage, repeatableStage]))).toBe('repeat_conversions_unsupported');
  });

  it('ignores stages for a manifest that never emits them', () => {
    expect(ruleError(() => assertStagesSupported(DISABLED_MANIFEST, [blindStage, repeatableStage]))).toBeUndefined();
  });
});

describe('program mode', () => {
  const locked: ProgramMode = { privacy_mode: 'M0', cookie_mode: 'off' };
  const looser: ProgramMode[] = [
    { privacy_mode: 'M1', cookie_mode: 'off' },
    { privacy_mode: 'M2', cookie_mode: 'on' },
    { privacy_mode: 'M0', cookie_mode: 'consent_gated' },
  ];

  it('allows an under-18 audience only M0 without cookies', () => {
    expect(ruleError(() => assertProgramModeAllowed(under18, locked))).toBeUndefined();
    for (const mode of looser) {
      expect(ruleError(() => assertProgramModeAllowed(under18, mode))).toBe('under_18_requires_m0');
      expect(ruleError(() => assertProgramModeAllowed(conversion, mode))).toBeUndefined();
    }
  });

  it('is forced to M0 by an under-18 audience alone', () => {
    expect([under18, conversion, DISABLED_MANIFEST].map(forcesM0)).toEqual([true, false, false]);
  });

  it('locks an under-18 audience to M0 and keeps the requested mode otherwise', () => {
    for (const mode of looser) {
      expect(lockProgramMode(under18, mode)).toEqual(locked);
      expect(lockProgramMode(conversion, mode)).toEqual(mode);
    }
  });
});
