import type { ProgramSettings } from '@waggle/contracts/dtos';
import type { AudienceAgePolicy, CookieMode, PrivacyMode } from '@waggle/contracts/enums';
import { changesOf, createChecks, type FormResult } from '../form/checks';
import { LABEL_ERROR, readOptionalLabel } from '../form/text';
import { fromUtcInput, toUtcInput } from '../form/utc';

export const PRIVACY_MODE_LABELS: Readonly<Record<PrivacyMode, string>> = {
  M0: 'M0: no login state, no cookie',
  M1: 'M1: login state, no cookie',
  M2: 'M2: login state and first-party cookie',
};
export const COOKIE_MODE_LABELS: Readonly<Record<CookieMode, string>> = {
  off: 'Off',
  consent_gated: 'Only after consent',
  on: 'On',
};

export interface PrivacyFields {
  privacy_mode: PrivacyMode;
  cookie_mode: CookieMode;
  audience_age_policy: AudienceAgePolicy;
  review_window_active: boolean;
  privacy_policy_version: string;
  privacy_policy_approved_at: string;
}

export const privacyFields = (program: ProgramSettings): PrivacyFields => ({
  privacy_mode: program.privacy_mode,
  cookie_mode: program.cookie_mode,
  audience_age_policy: program.audience_age_policy,
  review_window_active: program.review_window_active,
  privacy_policy_version: program.privacy_policy_version ?? '',
  privacy_policy_approved_at: toUtcInput(program.privacy_policy_approved_at),
});

/** The pairs that program_mode_matrix allows (V3 §3.3). */
export const cookieModesFor = (mode: PrivacyMode): readonly CookieMode[] => (mode === 'M2' ? ['consent_gated', 'on'] : ['off']);

export const privacyModesFor = (audience: AudienceAgePolicy): readonly PrivacyMode[] => (audience === 'under_18_forced_m0' ? ['M0'] : ['M0', 'M1', 'M2']);

/** Moves the dependent choices along, towards less tracking, so the form never shows a pair that cannot be saved. */
export function withAllowedModes(values: PrivacyFields): PrivacyFields {
  const [strictest = 'M0', ...looser] = privacyModesFor(values.audience_age_policy);
  const privacy_mode = [strictest, ...looser].includes(values.privacy_mode) ? values.privacy_mode : strictest;
  const cookies = cookieModesFor(privacy_mode);
  return { ...values, privacy_mode, cookie_mode: cookies.includes(values.cookie_mode) ? values.cookie_mode : (cookies[0] ?? 'off') };
}

export function privacyPatchBody(program: ProgramSettings, values: PrivacyFields): FormResult<Partial<ProgramSettings>> {
  const { need, result } = createChecks();
  const { privacy_mode, cookie_mode, audience_age_policy, review_window_active } = values;
  return changesOf(program, result({
    privacy_mode, cookie_mode, audience_age_policy, review_window_active,
    privacy_policy_version: need('privacy_policy_version', readOptionalLabel(values.privacy_policy_version), LABEL_ERROR),
    privacy_policy_approved_at: need(
      'privacy_policy_approved_at', fromUtcInput(values.privacy_policy_approved_at, program.privacy_policy_approved_at), 'Enter a complete date and time.',
    ),
  }));
}
