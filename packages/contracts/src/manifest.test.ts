import { describe, expect, it } from 'vitest';
import { ConnectorCapabilityManifestSchema, RetentionRuleSchema } from './manifest';
import type { ConnectorCapabilityManifest } from './manifest';
import { isIncompleteViewEnabled } from './navigation';

const manifest: ConnectorCapabilityManifest = {
  supports_arrival_logging: true,
  supports_edge_wrap: true,
  supports_first_party_cookie: true,
  supports_login_state_carry: true,
  supports_multi_touch: true,
  supports_stage_progress: true,
  supports_incomplete_pii_lookup: true,
  supports_origin_reminders: true,
  supports_self_report: true,
  supports_decision_blindness: true,
  supports_opt_out: true,
  supports_erasure_webhook: true,
  supports_repeat_conversions: false,
  audience_age_policy: 'mixed_or_unknown',
  data_provenance_class: 'first_party',
  required_retention_rules: [
    { object_class: 'arrival', max_age_days: 396 },
    { object_class: 'subject', anchor: 'program_end_plus_24m' },
  ],
};

describe('connector manifest', () => {
  it('has exactly 16 mandatory fields and no others', () => {
    const fields = Object.keys(ConnectorCapabilityManifestSchema.shape);
    expect(fields).toHaveLength(16);
    expect(ConnectorCapabilityManifestSchema.parse(manifest)).toEqual(manifest);
    for (const field of fields) {
      expect(ConnectorCapabilityManifestSchema.safeParse({ ...manifest, [field]: undefined }).success, field).toBe(false);
    }
    expect(ConnectorCapabilityManifestSchema.safeParse({ ...manifest, connector_name: 'x' }).success).toBe(false);
  });

  it('takes one retention limit per rule', () => {
    expect(RetentionRuleSchema.safeParse({ object_class: 'a' }).success).toBe(false);
    expect(RetentionRuleSchema.safeParse({ object_class: 'a', max_age_days: 0 }).success).toBe(false);
    expect(
      RetentionRuleSchema.safeParse({ object_class: 'a', max_age_days: 1, anchor: 'program_end_plus_24m' }).success,
    ).toBe(false);
  });
});

describe('incomplete view gating', () => {
  it('needs one connector that reports stage progress', () => {
    const without = { ...manifest, supports_stage_progress: false };
    expect(isIncompleteViewEnabled([])).toBe(false);
    expect(isIncompleteViewEnabled([without])).toBe(false);
    expect(isIncompleteViewEnabled([without, manifest])).toBe(true);
  });
});
