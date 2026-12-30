import {
  ConnectorCapabilityManifestSchema,
  INGEST_PROVENANCES,
  type ConnectorCapabilityManifest,
  type CookieMode,
  type PrivacyMode,
} from '@waggle/contracts';
import { deepFreeze, type FrozenConnectorManifest } from './frozen-manifest';

// V3 §2.4. What a connection may do follows from its stored manifest, never from its connector type.

/** Stands in for a connection that declares nothing: every capability is off and it cannot emit stages. */
export const DISABLED_MANIFEST: FrozenConnectorManifest = deepFreeze<ConnectorCapabilityManifest>({
  supports_arrival_logging: false,
  supports_edge_wrap: false,
  supports_first_party_cookie: false,
  supports_login_state_carry: false,
  supports_multi_touch: false,
  supports_stage_progress: false,
  supports_incomplete_pii_lookup: false,
  supports_origin_reminders: false,
  supports_self_report: false,
  supports_decision_blindness: false,
  supports_opt_out: false,
  supports_erasure_webhook: false,
  supports_repeat_conversions: false,
  audience_age_policy: 'mixed_or_unknown',
  data_provenance_class: 'platform_reported',
  required_retention_rules: [],
});

export type StoredManifest =
  | { readonly valid: true; readonly manifest: FrozenConnectorManifest }
  | { readonly valid: false; readonly manifest: typeof DISABLED_MANIFEST };

/**
 * Reads connection.capability_manifest_json, which is authoritative at runtime. A malformed value grants
 * nothing instead of throwing, so one bad row cannot take down a request that lists many connections.
 * Configuration writes must check `valid`: the age policy of a malformed manifest is not known.
 */
export function readStoredManifest(json: unknown): StoredManifest {
  const parsed = ConnectorCapabilityManifestSchema.safeParse(json);
  return parsed.success
    ? { valid: true, manifest: deepFreeze(parsed.data) }
    : { valid: false, manifest: DISABLED_MANIFEST };
}

/** Provider-only classes (platform_reported, linkedin_api) never emit stages. */
export function isConversionManifest(manifest: FrozenConnectorManifest): boolean {
  return (INGEST_PROVENANCES as readonly string[]).includes(manifest.data_provenance_class);
}

/** Arrivals and wrapped links are recorded against one program, so such a connection must name it. */
export function requiresProgramBinding(manifest: FrozenConnectorManifest): boolean {
  return manifest.supports_arrival_logging || manifest.supports_edge_wrap;
}

export interface StageCapabilityNeeds {
  key: string;
  is_decision_blind: boolean;
  is_repeatable: boolean;
}

export interface ProgramMode {
  privacy_mode: PrivacyMode;
  cookie_mode: CookieMode;
}

const RULE_MESSAGES = {
  decision_blindness_unsupported: 'decision-blind stages require a connector that supports decision blindness',
  repeat_conversions_unsupported: 'repeatable stages require a connector that supports repeat conversions',
  under_18_requires_m0: 'an under-18 audience requires privacy mode M0 with cookies off',
} as const;

export type ConnectorRuleErrorCode = keyof typeof RULE_MESSAGES;

export class ConnectorRuleError extends Error {
  readonly code: ConnectorRuleErrorCode;

  constructor(code: ConnectorRuleErrorCode) {
    super(RULE_MESSAGES[code]);
    this.name = 'ConnectorRuleError';
    this.code = code;
  }
}

/** Does nothing for a non-conversion manifest: it emits no stages, so stage flags do not concern it. */
export function assertStagesSupported(
  manifest: FrozenConnectorManifest,
  stages: Iterable<Readonly<StageCapabilityNeeds>>,
): void {
  if (!isConversionManifest(manifest)) return;
  for (const stage of stages) {
    if (stage.is_decision_blind && !manifest.supports_decision_blindness) {
      throw new ConnectorRuleError('decision_blindness_unsupported');
    }
    if (stage.is_repeatable && !manifest.supports_repeat_conversions) {
      throw new ConnectorRuleError('repeat_conversions_unsupported');
    }
  }
}

export function assertProgramModeAllowed(manifest: FrozenConnectorManifest, mode: Readonly<ProgramMode>): void {
  if (!forcesM0(manifest)) return;
  if (mode.privacy_mode !== 'M0' || mode.cookie_mode !== 'off') throw new ConnectorRuleError('under_18_requires_m0');
}

/** The mode to store: an under-18 audience overrides whatever was requested. */
export function lockProgramMode(manifest: FrozenConnectorManifest, requested: Readonly<ProgramMode>): ProgramMode {
  return forcesM0(manifest)
    ? { privacy_mode: 'M0', cookie_mode: 'off' }
    : { privacy_mode: requested.privacy_mode, cookie_mode: requested.cookie_mode };
}

/** Whether a program with such a connection has to stay at M0 with cookies off (V3 §2.4). */
export function forcesM0(manifest: FrozenConnectorManifest): boolean {
  return manifest.audience_age_policy === 'under_18_forced_m0';
}
