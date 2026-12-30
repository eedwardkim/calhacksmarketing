import { DISABLED_MANIFEST } from '@waggle/connector-sdk';
import { ConnectorCapabilityManifestSchema } from '@waggle/contracts/manifest';
import { describe, expect, it } from 'vitest';
import { connection, DELIVERY, thaw, WEBHOOK } from '../testing';
import { capabilityBody, capabilityFields, capabilityLimits, CAPABILITY_FLAGS, DAMAGED_MANIFEST, manifestEntries } from './manifest';

const off = thaw(DISABLED_MANIFEST);

describe('manifestEntries', () => {
  it('lists all 16 entries of the contract, in its order, also when everything is off', () => {
    const keys = manifestEntries(off).map(({ key }) => key);
    expect(keys).toHaveLength(16);
    expect(keys).toEqual(Object.keys(ConnectorCapabilityManifestSchema.shape));
    expect(manifestEntries(off).filter(({ value }) => value === false)).toHaveLength(13);
  });

  it('spells out both kinds of retention rules', () => {
    const rules = [{ object_class: 'post', max_age_days: 180 }, { object_class: 'person', anchor: 'program_end_plus_24m' as const }];
    const text = (required_retention_rules: typeof off.required_retention_rules) => manifestEntries({ ...off, required_retention_rules }).at(-1)?.value;
    expect([text([]), text(rules)]).toEqual(['No rules', 'post: 180 days; person: 24 months after the program ends']);
  });
});

describe('capabilityLimits', () => {
  it('offers what the type declares, and only audiences that are as protective', () => {
    const { offered, agePolicies } = capabilityLimits(WEBHOOK);
    expect([...offered]).toEqual(['supports_edge_wrap', 'supports_repeat_conversions']);
    expect(agePolicies).toEqual(['adult_18_plus', 'mixed_or_unknown', 'under_18_forced_m0']);
    const mixed = { ...WEBHOOK, manifest: { ...WEBHOOK.manifest, audience_age_policy: 'mixed_or_unknown' as const } };
    expect(capabilityLimits(mixed).agePolicies).toEqual(['mixed_or_unknown', 'under_18_forced_m0']);
  });

  it('offers nothing for a type that only receives deliveries, and everything for one without a declaration', () => {
    expect(capabilityLimits(DELIVERY)).toEqual({ offered: new Set(), agePolicies: ['mixed_or_unknown'] });
    expect(capabilityLimits(undefined).offered.size).toBe(CAPABILITY_FLAGS.length);
  });
});

describe('capabilityBody', () => {
  const stored = connection();

  it('sends the complete manifest, with the entries that nobody can edit', () => {
    const read = capabilityBody(stored, WEBHOOK, { ...capabilityFields(stored, WEBHOOK), supports_edge_wrap: false });
    expect(read).toEqual({ ok: true, body: { capability_manifest: { ...stored.capability_manifest, supports_edge_wrap: false } } });
    expect(ConnectorCapabilityManifestSchema.safeParse(read.ok && read.body.capability_manifest).success).toBe(true);
    expect(capabilityBody(stored, WEBHOOK, capabilityFields(stored, WEBHOOK))).toMatchObject({ ok: false });
  });

  it('starts a damaged connection from its type, and stores that even unchanged', () => {
    const damaged = connection({ status: 'error', last_error_class: DAMAGED_MANIFEST, capability_manifest: off });
    const fields = capabilityFields(damaged, WEBHOOK);
    expect(fields.supports_edge_wrap).toBe(true);
    expect(capabilityBody(damaged, WEBHOOK, fields)).toEqual({ ok: true, body: { capability_manifest: thaw(WEBHOOK.manifest) } });
    expect(capabilityBody(damaged, DELIVERY, capabilityFields(damaged, DELIVERY))).toEqual({ ok: true, body: { capability_manifest: off } });
  });
});
