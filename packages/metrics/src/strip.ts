import { isStalled } from './instant';

/** V3 §7.2, in order of precedence. Every account is on exactly one level. */
export const RECONCILIATION_STRIP_LEVELS = [
  'terminal_completed',
  'withdrawn_declined_reversed',
  'opted_out',
  'holdout',
  'cooldown_excluded',
  'stalled',
  'active',
  'account_only',
] as const;
export type ReconciliationStripLevel = (typeof RECONCILIATION_STRIP_LEVELS)[number];

const LABELS: Record<ReconciliationStripLevel, string> = {
  terminal_completed: 'Terminal / Completed',
  withdrawn_declined_reversed: 'Withdrawn / Declined / Reversed',
  opted_out: 'Opted-out',
  holdout: 'Holdout',
  cooldown_excluded: 'Cooldown / Excluded',
  stalled: 'Stalled',
  active: 'Active',
  account_only: 'Account Only',
};

export interface StripAccount {
  has_terminal_conversion: boolean;
  is_withdrawn_declined_or_reversed: boolean;
  is_opted_out: boolean;
  is_holdout: boolean;
  is_cooldown_or_excluded: boolean;
  last_active_at: string | null;
}

export interface ReconciliationStrip {
  total_accounts: number;
  levels: { level: ReconciliationStripLevel; label: string; count: number; pct: number }[];
}

export function classifyStripLevel(account: StripAccount, now: string): ReconciliationStripLevel {
  if (account.has_terminal_conversion) return 'terminal_completed';
  if (account.is_withdrawn_declined_or_reversed) return 'withdrawn_declined_reversed';
  if (account.is_opted_out) return 'opted_out';
  if (account.is_holdout) return 'holdout';
  if (account.is_cooldown_or_excluded) return 'cooldown_excluded';
  if (account.last_active_at === null) return 'account_only';
  return isStalled(account.last_active_at, now) ? 'stalled' : 'active';
}

export function computeReconciliationStrip(accounts: readonly StripAccount[], now: string): ReconciliationStrip {
  const levels = accounts.map((account) => classifyStripLevel(account, now));
  const counts = RECONCILIATION_STRIP_LEVELS.map((level) => levels.filter((other) => other === level).length);
  const tenths = shareInTenths(counts);
  return {
    total_accounts: accounts.length,
    levels: RECONCILIATION_STRIP_LEVELS.map((level, i) => ({
      level,
      label: LABELS[level],
      count: counts[i] ?? 0,
      pct: (tenths[i] ?? 0) / 10,
    })),
  };
}

/** Tenths of a percent that add up to exactly 1000, by largest remainder. The higher level wins a tie. */
function shareInTenths(counts: readonly number[]): number[] {
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (total === 0) return counts.map(() => 0);
  const tenths = counts.map((count) => Math.floor((count * 1000) / total));
  const missing = 1000 - tenths.reduce((sum, value) => sum + value, 0);
  const roundedUp = counts
    .map((count, index) => ({ index, remainder: (count * 1000) % total }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index)
    .slice(0, missing)
    .map(({ index }) => index);
  return tenths.map((value, index) => (roundedUp.includes(index) ? value + 1 : value));
}
