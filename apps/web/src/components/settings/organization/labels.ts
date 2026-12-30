import type { AudienceAgePolicy, ProgramState } from '@waggle/contracts/enums';

export const PROGRAM_STATE_LABELS: Readonly<Record<ProgramState, string>> = {
  pre_open: 'Before opening',
  open: 'Open',
  closed: 'Closed',
  event_live: 'Event is live',
  post_event: 'After the event',
};

export const AGE_POLICY_LABELS: Readonly<Record<AudienceAgePolicy, string>> = {
  adult_18_plus: 'Adults only (18 or older)',
  mixed_or_unknown: 'Mixed or unknown',
  under_18_forced_m0: 'Under 18 (always M0, no cookies)',
};
