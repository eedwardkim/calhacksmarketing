import type { ContactLeadWarmthTier, SubjectWarmthTier, WarmthInput, WarmthResult } from '@waggle/contracts';
import { DAY_MS, isStalled, parseInstant } from './instant';

const DEEP_MIN_SECTIONS = 2;
const WARM_MAX_DAYS = 14;
const COOL_MAX_DAYS = 60;

/** Two ladders for two populations; the order of the checks is the precedence of V3 §7.3. */
export function computeWarmth(pop: 'subject' | 'contact_lead', input: WarmthInput): WarmthResult {
  if (pop === 'subject') return { tier: subjectTier(input), last_signal_at: input.last_active_at };
  const tier = contactLeadTier(input);
  return { tier, last_signal_at: tier === 'unobservable' ? null : input.last_click_at };
}

function subjectTier(input: WarmthInput): SubjectWarmthTier {
  if (input.has_terminal_conversion) return 'terminal';
  if (input.last_active_at === null) return 'account_only';
  const deep = (input.completed_section_count ?? 0) >= DEEP_MIN_SECTIONS;
  if (isStalled(input.last_active_at, input.now)) return deep ? 'stalled_deep' : 'stalled_early';
  return deep ? 'active_deep' : 'active_early';
}

function contactLeadTier(input: WarmthInput): ContactLeadWarmthTier {
  if (input.opted_out_at !== null || input.unsubscribed_at !== null) return 'unsubscribed_suppressed';
  if (!input.cookie_tracking_enabled) return 'unobservable';
  if (input.last_click_at === null) return 'cold';
  const ageMs = parseInstant(input.now) - parseInstant(input.last_click_at);
  if (ageMs <= WARM_MAX_DAYS * DAY_MS) return 'warm';
  return ageMs <= COOL_MAX_DAYS * DAY_MS ? 'cool_dormant' : 'cold';
}
