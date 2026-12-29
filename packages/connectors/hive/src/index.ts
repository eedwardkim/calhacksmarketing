import { defineConnector } from '@waggle/connector-sdk';

/**
 * Progress-capable conversion origin (V3 §2.4, Appendix A). The origin runs @waggle/conversion-sdk, so
 * it serves /r/, carries refs through login and cookie, and reports section progress.
 *
 * This declares what the origin can do. What a program actually uses is set per program: privacy_mode
 * and cookie_mode still gate the cookie, and review_window_active still blocks /incomplete.
 */
export const hiveConnector = defineConnector({
  connectorType: 'hive',
  manifest: {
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
    supports_repeat_conversions: false, // every stage in the preset is first_entry_only
    audience_age_policy: 'mixed_or_unknown',
    data_provenance_class: 'origin_measured',
    required_retention_rules: [{ object_class: 'subject_linkage', anchor: 'program_end_plus_24m' }],
  },
});
