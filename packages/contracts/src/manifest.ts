import { z } from 'zod';
import { AudienceAgePolicySchema, DataProvenanceClassSchema } from './enums';

// V3 §2.4. Core code branches on these capabilities, never on a connector name.

export const RetentionRuleSchema = z.union([
  z.strictObject({ object_class: z.string().min(1), max_age_days: z.int().positive() }),
  z.strictObject({ object_class: z.string().min(1), anchor: z.literal('program_end_plus_24m') }),
]);
export type RetentionRule = z.infer<typeof RetentionRuleSchema>;

export const ConnectorCapabilityManifestSchema = z.strictObject({
  supports_arrival_logging: z.boolean(),
  supports_edge_wrap: z.boolean(),
  supports_first_party_cookie: z.boolean(),
  supports_login_state_carry: z.boolean(),
  supports_multi_touch: z.boolean(),
  supports_stage_progress: z.boolean(),
  supports_incomplete_pii_lookup: z.boolean(),
  supports_origin_reminders: z.boolean(),
  supports_self_report: z.boolean(),
  supports_decision_blindness: z.boolean(),
  supports_opt_out: z.boolean(),
  supports_erasure_webhook: z.boolean(),
  supports_repeat_conversions: z.boolean(),
  audience_age_policy: AudienceAgePolicySchema,
  data_provenance_class: DataProvenanceClassSchema,
  required_retention_rules: z.array(RetentionRuleSchema),
});
export type ConnectorCapabilityManifest = z.infer<typeof ConnectorCapabilityManifestSchema>;
