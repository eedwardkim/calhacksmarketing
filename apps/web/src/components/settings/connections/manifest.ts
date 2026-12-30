import type { ConnectionSettings } from '@waggle/contracts/dtos';
import { AUDIENCE_AGE_POLICIES, type AudienceAgePolicy, type DataProvenanceClass } from '@waggle/contracts/enums';
import type { ConnectorCapabilityManifest, RetentionRule } from '@waggle/contracts/manifest';
import { changesOf, type FormResult } from '../form/checks';
import { AGE_POLICY_LABELS } from '../organization/labels';
import type { ConnectorType } from '../types';

export type CapabilityFlag = Extract<keyof ConnectorCapabilityManifest, `supports_${string}`>;

/** The first 13 of the 16 manifest entries (V3 §2.4), in the order of the specification. */
export const CAPABILITY_FLAGS: readonly { name: CapabilityFlag; label: string }[] = [
  { name: 'supports_arrival_logging', label: 'Logs arrivals at the origin' },
  { name: 'supports_edge_wrap', label: 'Uses wrapped short links' },
  { name: 'supports_first_party_cookie', label: 'Sets a first-party cookie' },
  { name: 'supports_login_state_carry', label: 'Carries links through sign-in' },
  { name: 'supports_multi_touch', label: 'Reports every touch, not only the last' },
  { name: 'supports_stage_progress', label: 'Reports progress by section' },
  { name: 'supports_incomplete_pii_lookup', label: 'Looks up contact data on demand' },
  { name: 'supports_origin_reminders', label: 'Sends reminders' },
  { name: 'supports_self_report', label: 'Asks people how they heard about it' },
  { name: 'supports_decision_blindness', label: 'Hides decisions from marketing' },
  { name: 'supports_opt_out', label: 'Lets people opt out of linking' },
  { name: 'supports_erasure_webhook', label: 'Reports deleted people' },
  { name: 'supports_repeat_conversions', label: 'Reports repeat conversions' },
];

const PROVENANCE_CLASS_LABELS: Readonly<Record<DataProvenanceClass, string>> = {
  first_party: 'First party',
  origin_measured: 'Measured at the origin',
  client_supplied: 'Supplied by your team',
  linkedin_api: 'LinkedIn API',
  platform_reported: 'Reported by a platform',
};

const ruleText = (rule: RetentionRule): string =>
  'max_age_days' in rule ? `${rule.object_class}: ${rule.max_age_days} days` : `${rule.object_class}: 24 months after the program ends`;

export interface ManifestEntry {
  key: keyof ConnectorCapabilityManifest;
  label: string;
  /** A boolean is a capability that is on or off. */
  value: boolean | string;
}

/** All 16 entries. What is off is listed too, so nobody has to guess what is missing. */
export function manifestEntries(manifest: ConnectorCapabilityManifest): ManifestEntry[] {
  const rules = manifest.required_retention_rules;
  return [
    ...CAPABILITY_FLAGS.map(({ name, label }) => ({ key: name, label, value: manifest[name] })),
    { key: 'audience_age_policy', label: 'Audience', value: AGE_POLICY_LABELS[manifest.audience_age_policy] },
    { key: 'data_provenance_class', label: 'Origin of the data', value: PROVENANCE_CLASS_LABELS[manifest.data_provenance_class] },
    { key: 'required_retention_rules', label: 'Required retention', value: rules.length === 0 ? 'No rules' : rules.map(ruleText).join('; ') },
  ];
}

export const DAMAGED_MANIFEST = 'invalid_capability_manifest';

export interface CapabilityLimits {
  offered: ReadonlySet<CapabilityFlag>;
  /** At least as protective as the connector type itself. */
  agePolicies: readonly AudienceAgePolicy[];
}

/** The API accepts nothing beyond the registered type. A type that is not registered has declared no limit. */
export function capabilityLimits(registered: ConnectorType | undefined): CapabilityLimits {
  const flags = CAPABILITY_FLAGS.map(({ name }) => name);
  if (!registered) return { offered: new Set(flags), agePolicies: AUDIENCE_AGE_POLICIES };
  const { manifest, deliveryOnly } = registered;
  // AUDIENCE_AGE_POLICIES runs from the least to the most protective.
  const stricter = AUDIENCE_AGE_POLICIES.slice(AUDIENCE_AGE_POLICIES.indexOf(manifest.audience_age_policy));
  return { offered: new Set(flags.filter((name) => manifest[name])), agePolicies: deliveryOnly ? [manifest.audience_age_policy] : stricter };
}

export type CapabilityFields = Record<CapabilityFlag, boolean> & { audience_age_policy: AudienceAgePolicy };

/** What the form starts from. A damaged manifest says nothing, so there the type's own declaration is the start. */
function currentManifest(connection: ConnectionSettings, registered: ConnectorType | undefined): ConnectorCapabilityManifest {
  const damaged = connection.last_error_class === DAMAGED_MANIFEST;
  const { data_provenance_class, required_retention_rules, ...rest } = connection.capability_manifest;
  const source = registered?.manifest;
  return {
    ...(damaged && source ? source : rest),
    // These two describe the connector type, so they are never up to a person.
    data_provenance_class: source?.data_provenance_class ?? data_provenance_class,
    required_retention_rules: source ? [...source.required_retention_rules] : required_retention_rules,
  };
}

export function capabilityFields(connection: ConnectionSettings, registered: ConnectorType | undefined): CapabilityFields {
  const { data_provenance_class: _class, required_retention_rules: _rules, ...fields } = currentManifest(connection, registered);
  return fields;
}

type ManifestPatch = Partial<Pick<ConnectionSettings, 'capability_manifest'>>;

export function capabilityBody(connection: ConnectionSettings, registered: ConnectorType | undefined, values: CapabilityFields): FormResult<ManifestPatch> {
  const capability_manifest = { ...currentManifest(connection, registered), ...values };
  // Storing a damaged manifest again is a change, even when it grants as little as the damaged one does.
  if (connection.last_error_class === DAMAGED_MANIFEST) return { ok: true, body: { capability_manifest } };
  return changesOf<ManifestPatch>(
    { capability_manifest: sorted(connection.capability_manifest) }, { ok: true, body: { capability_manifest: sorted(capability_manifest) } },
  );
}

/** Both sides of the comparison need their entries in the same order. */
const sorted = (manifest: ConnectorCapabilityManifest): ConnectorCapabilityManifest =>
  Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b))) as ConnectorCapabilityManifest;
