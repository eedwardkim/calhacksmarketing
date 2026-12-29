import type { WarmthInput } from '@waggle/contracts';
import { describe, expect, it } from 'vitest';
import { computeWarmth } from './warmth';

const NOW = '2026-06-30T12:00:00Z';
const EXACTLY_48_H_AGO = '2026-06-28T12:00:00Z';
const OVER_48_H_AGO = '2026-06-28T11:59:59.999Z';
const EXACTLY_14_D_AGO = '2026-06-16T12:00:00Z';
const OVER_14_D_AGO = '2026-06-16T11:59:59.999Z';
const EXACTLY_60_D_AGO = '2026-05-01T12:00:00Z';
const OVER_60_D_AGO = '2026-05-01T11:59:59.999Z';

const input = (overrides: Partial<WarmthInput>): WarmthInput => ({
  now: NOW,
  cookie_tracking_enabled: true,
  last_active_at: null,
  last_click_at: null,
  completed_section_count: null,
  total_sections: null,
  has_terminal_conversion: false,
  opted_out_at: null,
  unsubscribed_at: null,
  ...overrides,
});

describe('computeWarmth for subjects', () => {
  const tier = (overrides: Partial<WarmthInput>) => computeWarmth('subject', input(overrides)).tier;

  it('stalls after more than 48 hours, and is deep from two sections on', () => {
    expect(tier({ last_active_at: EXACTLY_48_H_AGO, completed_section_count: 1 })).toBe('active_early');
    expect(tier({ last_active_at: EXACTLY_48_H_AGO, completed_section_count: 2 })).toBe('active_deep');
    expect(tier({ last_active_at: OVER_48_H_AGO, completed_section_count: 1 })).toBe('stalled_early');
    expect(tier({ last_active_at: OVER_48_H_AGO, completed_section_count: 2 })).toBe('stalled_deep');
    expect(tier({ last_active_at: NOW, completed_section_count: null })).toBe('active_early');
  });

  it('puts a terminal conversion first, then a missing activity', () => {
    expect(tier({ has_terminal_conversion: true })).toBe('terminal');
    expect(tier({ has_terminal_conversion: true, last_active_at: OVER_48_H_AGO })).toBe('terminal');
    expect(tier({ completed_section_count: 4 })).toBe('account_only');
  });

  it('reports the last activity and does not depend on cookie tracking', () => {
    expect(
      computeWarmth('subject', input({ last_active_at: NOW, last_click_at: OVER_60_D_AGO, cookie_tracking_enabled: false })),
    ).toEqual({ tier: 'active_early', last_signal_at: NOW });
    expect(computeWarmth('subject', input({ last_click_at: NOW }))).toEqual({ tier: 'account_only', last_signal_at: null });
  });
});

describe('computeWarmth for contact leads', () => {
  const tier = (overrides: Partial<WarmthInput>) => computeWarmth('contact_lead', input(overrides)).tier;

  it('cools with the age of the last click', () => {
    expect(tier({ last_click_at: NOW })).toBe('warm');
    expect(tier({ last_click_at: EXACTLY_14_D_AGO })).toBe('warm');
    expect(tier({ last_click_at: OVER_14_D_AGO })).toBe('cool_dormant');
    expect(tier({ last_click_at: EXACTLY_60_D_AGO })).toBe('cool_dormant');
    expect(tier({ last_click_at: OVER_60_D_AGO })).toBe('cold');
    expect(tier({})).toBe('cold');
  });

  it('puts opt-out and unsubscribe first, then missing tracking', () => {
    expect(tier({ last_click_at: NOW, unsubscribed_at: NOW })).toBe('unsubscribed_suppressed');
    expect(tier({ opted_out_at: NOW, cookie_tracking_enabled: false })).toBe('unsubscribed_suppressed');
    expect(tier({ last_click_at: NOW, cookie_tracking_enabled: false })).toBe('unobservable');
    expect(tier({ cookie_tracking_enabled: false })).toBe('unobservable');
  });

  it('reports the last click unless the lead is unobservable', () => {
    const lead = { last_active_at: OVER_60_D_AGO, last_click_at: NOW };
    expect(computeWarmth('contact_lead', input(lead))).toEqual({ tier: 'warm', last_signal_at: NOW });
    expect(computeWarmth('contact_lead', input({ ...lead, cookie_tracking_enabled: false }))).toEqual({
      tier: 'unobservable',
      last_signal_at: null,
    });
  });

  it('rejects timestamps it cannot read', () => {
    expect(() => tier({ last_click_at: 'yesterday' })).toThrow(RangeError);
  });
});
