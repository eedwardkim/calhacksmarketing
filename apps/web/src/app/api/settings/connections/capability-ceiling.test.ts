import { createConnectorRegistry, createDeliveryWebhookRegistry, DISABLED_MANIFEST, type FrozenConnectorManifest } from '@waggle/connector-sdk';
import { AUDIENCE_AGE_POLICIES, DATA_PROVENANCE_CLASSES } from '@waggle/contracts/enums';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApiError } from '../../../../lib/errors';
import { assertWithinRegistered } from './capability-ceiling';

const FLAGS = Object.keys(DISABLED_MANIFEST).filter((field) => field.startsWith('supports_'));
const flags = (value: boolean) => Object.fromEntries(FLAGS.map((flag) => [flag, value]));
const RULES = [{ object_class: 'subject_linkage', anchor: 'program_end_plus_24m' }, { object_class: 'lead', max_age_days: 90 }] as const;
const nothing: FrozenConnectorManifest = { ...DISABLED_MANIFEST, data_provenance_class: 'origin_measured', required_retention_rules: RULES };
const everything: FrozenConnectorManifest = { ...nothing, ...flags(true) };

function check(registered: FrozenConnectorManifest, change: object, connectorType = 'registered'): string {
  const types = {
    connectors: createConnectorRegistry([{ connectorType: 'registered', manifest: registered }]),
    deliveryWebhooks: createDeliveryWebhookRegistry([{ connectorType: 'deliveries', requiresProgramBinding: true, configSchema: z.unknown() }]),
  };
  try {
    assertWithinRegistered(types, connectorType, { ...registered, ...change } as FrozenConnectorManifest);
    return 'ok';
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return `${error.status} ${error.code}`;
  }
}
const FORBIDDEN = '422 capability_widening_forbidden';

describe('capability ceiling', () => {
  it('covers 13 capabilities, each of which can be switched off but not on', () => {
    expect(FLAGS).toHaveLength(13);
    for (const flag of FLAGS) {
      expect(check(everything, { [flag]: false }), flag).toBe('ok');
      expect(check(nothing, { [flag]: true }), flag).toBe(FORBIDDEN);
    }
    expect([check(everything, {}), check(nothing, {}), check(everything, flags(false))]).toEqual(['ok', 'ok', 'ok']);
  });

  it('lets the age policy only stay or tighten', () => {
    const allowed = Object.fromEntries(AUDIENCE_AGE_POLICIES.map((audience_age_policy) => [
      audience_age_policy, AUDIENCE_AGE_POLICIES.filter((candidate) => check({ ...nothing, audience_age_policy }, { audience_age_policy: candidate }) === 'ok').sort(),
    ]));
    expect(allowed).toEqual({
      adult_18_plus: ['adult_18_plus', 'mixed_or_unknown', 'under_18_forced_m0'],
      mixed_or_unknown: ['mixed_or_unknown', 'under_18_forced_m0'],
      under_18_forced_m0: ['under_18_forced_m0'],
    });
  });

  it('fixes the provenance class', () => {
    expect(DATA_PROVENANCE_CLASSES.filter((data_provenance_class) => check(nothing, { data_provenance_class }) === 'ok')).toEqual(['origin_measured']);
  });

  it('fixes the retention rules, whatever the order of keys in one rule', () => {
    const [linkage, lead] = RULES;
    expect(check(nothing, { required_retention_rules: [{ anchor: linkage.anchor, object_class: linkage.object_class }, { ...lead }] })).toBe('ok');
    for (const required_retention_rules of [[], [linkage], [linkage, { ...lead, max_age_days: 91 }], [linkage, { ...lead, max_age_days: 30 }], [...RULES, lead], [lead, linkage]]) {
      expect(check(nothing, { required_retention_rules }), JSON.stringify(required_retention_rules)).toBe(FORBIDDEN);
    }
  });

  it('leaves a delivery webhook nothing but the all-off manifest', () => {
    const asDelivery = (change: object) => check(DISABLED_MANIFEST, change, 'deliveries');
    expect(asDelivery({})).toBe('ok');
    const changes = [
      ...FLAGS.map((flag) => ({ [flag]: true })),
      ...AUDIENCE_AGE_POLICIES.filter((policy) => policy !== DISABLED_MANIFEST.audience_age_policy).map((audience_age_policy) => ({ audience_age_policy })),
      ...DATA_PROVENANCE_CLASSES.filter((name) => name !== DISABLED_MANIFEST.data_provenance_class).map((data_provenance_class) => ({ data_provenance_class })),
      { required_retention_rules: [RULES[0]] },
    ];
    for (const change of changes) expect(asDelivery(change), JSON.stringify(change)).toBe(FORBIDDEN);
  });

  it('does not judge a type that is not registered', () => {
    expect(check(nothing, { ...flags(true), audience_age_policy: 'adult_18_plus', required_retention_rules: [] }, 'custom')).toBe('ok');
  });
});
