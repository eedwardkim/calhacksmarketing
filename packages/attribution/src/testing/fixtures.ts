import type {
  AttributionConversion,
  AttributionCreditTarget,
  AttributionInput,
  AttributionTouch,
} from '@waggle/contracts/domain';
import { ATTRIBUTION_VIEWS } from '@waggle/contracts/enums';

// Synthetic engine input. Every conversion enters at ENTERED_AT unless a test says otherwise.

export const ENTERED_AT = '2026-10-01T12:00:00Z';

const ID_KINDS = { org: 0, program: 1, run: 2, stage: 3, subject: 4, conversion: 5, touch: 6, placement: 7, bucket: 8 };

export function id(kind: keyof typeof ID_KINDS, n = 1): string {
  return `01940000-0000-7000-800${ID_KINDS[kind]}-${String(n).padStart(12, '0')}`;
}

/** Placement n belongs to bucket n and to no campaign. */
export function target(n = 1): AttributionCreditTarget {
  return { placement_ref_id: id('placement', n), source_bucket_id: id('bucket', n), campaign_id: null };
}

export function conversion(overrides: Partial<AttributionConversion> = {}): AttributionConversion {
  return {
    id: id('conversion'),
    subject_id: id('subject'),
    stage_id: id('stage'),
    entered_at: ENTERED_AT,
    current_state: 'active',
    is_funnel_eligible: true,
    ...overrides,
  };
}

/** A verified, signed click on placement 1. */
export function touch(n: number, arrivedAt: string, overrides: Partial<AttributionTouch> = {}): AttributionTouch {
  return {
    id: id('touch', n),
    subject_id: id('subject'),
    touch_type: 'click',
    touch_class: 'click',
    placement_ref_id: id('placement'),
    credit_target: target(),
    ref_integrity: 'signed_click',
    mixed_integrity: false,
    registry_status: 'verified',
    is_nurture: false,
    arrived_at: arrivedAt,
    ...overrides,
  };
}

export function onPlacement(n: number): Pick<AttributionTouch, 'placement_ref_id' | 'credit_target'> {
  return { placement_ref_id: id('placement', n), credit_target: target(n) };
}

export const UTM_ONLY = {
  touch_type: 'utm_only',
  ref_integrity: 'utm_only',
  placement_ref_id: null,
  credit_target: null,
} as const satisfies Partial<AttributionTouch>;

export function input(overrides: Partial<AttributionInput> = {}): AttributionInput {
  return {
    org_id: id('org'),
    program_id: id('program'),
    run_id: id('run'),
    window_days: 30,
    integrity_filter: 'all',
    views: ATTRIBUTION_VIEWS,
    conversions: [conversion()],
    touches: [],
    ...overrides,
  };
}
