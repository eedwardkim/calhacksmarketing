import { describe, expect, it } from 'vitest';
import { id, target } from './testing/fixtures';
import { toAttributionTouch, type AttributionTouchRow } from './touch-row';

const clicked = { ...target(1), campaign_id: '01940000-0000-7000-8009-000000000001' };
const parent = target(2);
const row = (overrides: Partial<AttributionTouchRow>): AttributionTouchRow => ({
  id: id('touch'),
  subject_id: id('subject'),
  touch_type: 'click',
  touch_class: 'shared',
  placement_ref_id: clicked.placement_ref_id,
  ref_integrity: 'registry_bare',
  mixed_integrity: true,
  registry_status: 'unverified',
  is_nurture: true,
  arrived_at: '2026-10-01T11:00:00.123456Z',
  clicked,
  parent: null,
  ...overrides,
});

describe('toAttributionTouch', () => {
  it('copies the stored columns and credits the clicked placement', () => {
    expect(toAttributionTouch(row({}))).toEqual({
      id: id('touch'),
      subject_id: id('subject'),
      touch_type: 'click',
      touch_class: 'shared',
      placement_ref_id: clicked.placement_ref_id,
      ref_integrity: 'registry_bare',
      mixed_integrity: true,
      registry_status: 'unverified',
      is_nurture: true,
      arrived_at: '2026-10-01T11:00:00.123456Z',
      credit_target: clicked,
    });
  });

  it.each([
    ['referral', { clicked }, clicked],
    ['click', { clicked: null, placement_ref_id: null }, null],
    ['relay', { clicked, parent }, parent],
    ['relay', { clicked, parent: null }, null],
    ['utm_only', { clicked: null, placement_ref_id: null }, null],
  ] as const)('%s with %j', (touch_type, overrides, expected) => {
    expect(toAttributionTouch(row({ touch_type, ...overrides })).credit_target).toEqual(expected);
  });

  it('keeps the clicked button of a relay for the duplicate-hop window', () => {
    expect(toAttributionTouch(row({ touch_type: 'relay', parent })).placement_ref_id).toBe(clicked.placement_ref_id);
  });
});
