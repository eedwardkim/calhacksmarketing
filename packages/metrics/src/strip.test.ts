import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { RECONCILIATION_STRIP_LEVELS, classifyStripLevel, computeReconciliationStrip, type StripAccount } from './strip';

const NOW = '2026-06-30T12:00:00Z';
const account = (overrides: Partial<StripAccount> = {}): StripAccount => ({
  has_terminal_conversion: false,
  is_withdrawn_declined_or_reversed: false,
  is_opted_out: false,
  is_holdout: false,
  is_cooldown_or_excluded: false,
  last_active_at: null,
  ...overrides,
});
const terminal = account({ has_terminal_conversion: true });
const active = account({ last_active_at: NOW });

describe('classifyStripLevel', () => {
  it('takes the first level that applies', () => {
    const everything: StripAccount = {
      has_terminal_conversion: true,
      is_withdrawn_declined_or_reversed: true,
      is_opted_out: true,
      is_holdout: true,
      is_cooldown_or_excluded: true,
      last_active_at: '2026-01-01T00:00:00Z',
    };
    const flags = [
      'has_terminal_conversion',
      'is_withdrawn_declined_or_reversed',
      'is_opted_out',
      'is_holdout',
      'is_cooldown_or_excluded',
    ] as const;
    // Clear the flags one after the other, highest first.
    const levels = [...flags, null].map((_flag, cleared) => {
      const rest = Object.fromEntries(flags.slice(0, cleared).map((flag) => [flag, false]));
      return classifyStripLevel({ ...everything, ...rest }, NOW);
    });
    expect(levels).toEqual(RECONCILIATION_STRIP_LEVELS.slice(0, 6));
  });

  it('stalls after more than 48 hours', () => {
    expect(classifyStripLevel(account({ last_active_at: '2026-06-28T12:00:00Z' }), NOW)).toBe('active');
    expect(classifyStripLevel(account({ last_active_at: '2026-06-28T11:59:59.999Z' }), NOW)).toBe('stalled');
    expect(classifyStripLevel(account(), NOW)).toBe('account_only');
  });
});

describe('computeReconciliationStrip', () => {
  const pct = (accounts: StripAccount[]) =>
    Object.fromEntries(
      computeReconciliationStrip(accounts, NOW)
        .levels.filter((item) => item.count > 0)
        .map((item) => [item.level, item.pct]),
    );

  it('lists all levels in order with their labels', () => {
    expect(computeReconciliationStrip([terminal, active, active, account()], NOW)).toEqual({
      total_accounts: 4,
      levels: [
        { level: 'terminal_completed', label: 'Terminal / Completed', count: 1, pct: 25 },
        { level: 'withdrawn_declined_reversed', label: 'Withdrawn / Declined / Reversed', count: 0, pct: 0 },
        { level: 'opted_out', label: 'Opted-out', count: 0, pct: 0 },
        { level: 'holdout', label: 'Holdout', count: 0, pct: 0 },
        { level: 'cooldown_excluded', label: 'Cooldown / Excluded', count: 0, pct: 0 },
        { level: 'stalled', label: 'Stalled', count: 0, pct: 0 },
        { level: 'active', label: 'Active', count: 2, pct: 50 },
        { level: 'account_only', label: 'Account Only', count: 1, pct: 25 },
      ],
    });
  });

  it('gives the missing tenth to the largest remainder, then to the higher level', () => {
    // 33.33 each: one tenth is missing and all remainders are equal.
    expect(pct([account(), active, terminal])).toEqual({ terminal_completed: 33.4, active: 33.3, account_only: 33.3 });
    // 16.66 and 83.33: the smaller share has the larger remainder.
    expect(pct([active, account(), account(), account(), account(), account()])).toEqual({ active: 16.7, account_only: 83.3 });
  });

  it('has only zeros without accounts', () => {
    const strip = computeReconciliationStrip([], NOW);
    expect(strip.total_accounts).toBe(0);
    expect(strip.levels.map((item) => item.pct)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('counts every account once and always adds up to 100.0', () => {
    const arbAccount = fc.record({
      has_terminal_conversion: fc.boolean(),
      is_withdrawn_declined_or_reversed: fc.boolean(),
      is_opted_out: fc.boolean(),
      is_holdout: fc.boolean(),
      is_cooldown_or_excluded: fc.boolean(),
      last_active_at: fc.constantFrom(null, NOW, '2026-01-01T00:00:00Z'),
    });
    fc.assert(
      fc.property(fc.array(arbAccount, { minLength: 1, maxLength: 60 }), (accounts) => {
        const { levels } = computeReconciliationStrip(accounts, NOW);
        expect(levels.reduce((sum, item) => sum + item.count, 0)).toBe(accounts.length);
        expect(levels.reduce((sum, item) => sum + Math.round(item.pct * 10), 0)).toBe(1000);
      }),
      { numRuns: 200 },
    );
  });
});
