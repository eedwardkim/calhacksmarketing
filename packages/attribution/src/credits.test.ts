import type { AttributionInput, AttributionTouch } from '@waggle/contracts/domain';
import { ATTRIBUTION_VIEWS, type AttributionView } from '@waggle/contracts/enums';
import { describe, expect, it } from 'vitest';
import { computeRunCredits } from './credits';
import { conversion, ENTERED_AT, id, input, onPlacement, target, touch, UTM_ONLY } from './testing/fixtures';

const N_VIEWS = ['last_touch', 'linear', 'position_40_20_40', 'time_decay_7d'] as const;
const BARE = { ref_integrity: 'registry_bare' } as const;
const NURTURE = { is_nurture: true } as const;

const credits = (touches: AttributionTouch[], overrides: Partial<AttributionInput> = {}) =>
  computeRunCredits(input({ touches, ...overrides }));

/** Touch number (null without a touch) and micros of every row of one view. */
function shares(view: AttributionView, touches: AttributionTouch[], overrides: Partial<AttributionInput> = {}) {
  return credits(touches, overrides)
    .filter((row) => row.view === view)
    .map((row) => [row.touch_id && Number(row.touch_id.slice(-12)), row.credit_micros]);
}
const kinds = (touches: AttributionTouch[], overrides: Partial<AttributionInput> = {}) =>
  Object.fromEntries(credits(touches, overrides).map((row) => [row.view, row.credit_kind]));
const inEveryView = (kind: string) => Object.fromEntries(ATTRIBUTION_VIEWS.map((view) => [view, kind]));

describe('credit rows', () => {
  it('stamps the run keys, the target and the integrity of the credited touch', () => {
    const credit_target = { ...target(), campaign_id: '01940000-0000-7000-8009-000000000001' };
    expect(credits([touch(1, '2026-09-30T12:00:00Z', { credit_target })], { views: ['linear'] })).toEqual([{
      org_id: id('org'),
      run_id: id('run'),
      program_id: id('program'),
      conversion_id: id('conversion'),
      view: 'linear',
      credit_kind: 'attributed',
      touch_id: id('touch'),
      ...credit_target,
      ref_integrity: 'signed_click',
      mixed_integrity: false,
      credit_micros: 1_000_000,
    }]);
  });

  it('is unattributed in every view without a touch', () => {
    const rows = credits([]);
    expect(rows.map((row) => row.view)).toEqual(ATTRIBUTION_VIEWS);
    for (const row of rows) {
      expect(row).toEqual({
        org_id: id('org'),
        run_id: id('run'),
        program_id: id('program'),
        conversion_id: id('conversion'),
        view: row.view,
        credit_kind: 'unattributed',
        touch_id: null,
        source_bucket_id: null,
        placement_ref_id: null,
        campaign_id: null,
        ref_integrity: null,
        mixed_integrity: false,
        credit_micros: 1_000_000,
      });
    }
  });

  it('covers exactly the requested views, once each, with the conversions in input order', () => {
    const conversions = [2, 1].map((n) => conversion({ id: id('conversion', n), subject_id: id('subject', n) }));
    const rows = credits([touch(1, '2026-09-30T12:00:00Z')], {
      conversions,
      views: ['last_touch', 'first_touch', 'last_touch'],
    });
    expect(rows.map((row) => [row.conversion_id, row.view, row.credit_kind])).toEqual([
      [id('conversion', 2), 'last_touch', 'unattributed'],
      [id('conversion', 2), 'first_touch', 'unattributed'],
      [id('conversion', 1), 'last_touch', 'attributed'],
      [id('conversion', 1), 'first_touch', 'attributed'],
    ]);
  });

  it.each([
    { current_state: 'withdrawn' },
    { current_state: 'declined' },
    { current_state: 'deferred' },
    { current_state: 'reversed' },
    { is_funnel_eligible: false },
  ] as const)('skips a conversion with %j', (overrides) => {
    expect(credits([touch(1, '2026-09-30T12:00:00Z')], { conversions: [conversion(overrides)] })).toEqual([]);
  });

  it.each([0, 14, 31, -7, Number.NaN])('rejects a window of %d days', (days) => {
    const window_days = days as AttributionInput['window_days'];
    expect(() => credits([], { window_days, conversions: [] })).toThrow(RangeError);
  });
});

describe('views over several touches', () => {
  const day = (n: number, placement: number) =>
    touch(n, `2026-09-${String(20 + n).padStart(2, '0')}T12:00:00Z`, onPlacement(placement));
  const path = [day(1, 1), day(2, 2), day(3, 3), day(4, 4), day(5, 5)];

  it('position_40_20_40 for one to five touches', () => {
    const position = (n: number) => shares('position_40_20_40', path.slice(0, n));
    expect(position(1)).toEqual([[1, 1_000_000]]);
    expect(position(2)).toEqual([[1, 500_000], [2, 500_000]]);
    expect(position(3)).toEqual([[1, 400_000], [2, 200_000], [3, 400_000]]);
    expect(position(4)).toEqual([[1, 400_000], [2, 100_000], [3, 100_000], [4, 400_000]]);
    expect(position(5)).toEqual([[1, 400_000], [2, 66_667], [3, 66_667], [4, 66_666], [5, 400_000]]);
  });

  it('linear thirds give the odd micro to the earliest touch', () => {
    expect(shares('linear', path.slice(0, 3))).toEqual([[1, 333_334], [2, 333_333], [3, 333_333]]);
  });

  it('time_decay_7d gives a touch one half-life older half the weight', () => {
    const touches = [touch(1, ENTERED_AT), touch(2, '2026-09-24T12:00:00Z', onPlacement(2))];
    expect(shares('time_decay_7d', touches)).toEqual([[2, 333_333], [1, 666_667]]);
  });

  it('first and last touch take the ends of the path', () => {
    expect(shares('first_touch', path)).toEqual([[1, 1_000_000]]);
    expect(shares('last_touch', path)).toEqual([[5, 1_000_000]]);
  });

  it('orders touches of the same instant by id and does not depend on the input order', () => {
    const at = '2026-09-30T12:00:00Z';
    const touches = [touch(3, at, onPlacement(3)), touch(1, at), touch(2, at, onPlacement(2))];
    expect(shares('first_touch', touches)).toEqual([[1, 1_000_000]]);
    expect(shares('last_touch', touches)).toEqual([[3, 1_000_000]]);
    expect(shares('linear', touches)).toEqual([[1, 333_334], [2, 333_333], [3, 333_333]]);
    expect(credits(touches.toReversed())).toEqual(credits(touches));
  });

  it('orders touches within one millisecond', () => {
    const touches = [touch(1, '2026-09-30T12:00:00.000200Z'), touch(2, '2026-09-30T12:00:00.000100Z', onPlacement(2))];
    expect(shares('first_touch', touches)).toEqual([[2, 1_000_000]]);
    expect(shares('last_touch', touches)).toEqual([[1, 1_000_000]]);
  });

  it('credits a touch to every conversion of its own subject only', () => {
    const conversions = [1, 2, 3].map((n) =>
      conversion({ id: id('conversion', n), subject_id: id('subject', n === 3 ? 2 : 1) }));
    const rows = credits([touch(1, '2026-09-30T12:00:00Z')], { conversions, views: ['last_touch'] });
    expect(rows.map((row) => row.credit_kind)).toEqual(['attributed', 'attributed', 'unattributed']);
  });
});

describe('eligible touches', () => {
  it.each([
    [7, '2026-09-24T12:00:00Z', '2026-09-24T11:59:59.999999Z'],
    [30, '2026-09-01T12:00:00Z', '2026-09-01T11:59:59.999999Z'],
    [60, '2026-08-02T12:00:00Z', '2026-08-02T11:59:59.999999Z'],
  ] as const)('includes the start of a %i-day window and nothing before it', (window_days, start, before) => {
    expect(kinds([touch(1, start)], { window_days })).toEqual(inEveryView('attributed'));
    expect(kinds([touch(1, before)], { window_days })).toEqual(inEveryView('unattributed'));
  });

  it('excludes a touch one microsecond after the conversion, even within the same millisecond', () => {
    const conversions = [conversion({ entered_at: '2026-10-01T12:00:00.000500Z' })];
    const kindsAt = (arrivedAt: string) => kinds([touch(1, arrivedAt)], { conversions });
    expect(kindsAt('2026-10-01T12:00:00.000500Z')).toEqual(inEveryView('attributed'));
    expect(kindsAt('2026-10-01T14:00:00.000500+02:00')).toEqual(inEveryView('attributed'));
    expect(kindsAt('2026-10-01T12:00:00.000501Z')).toEqual(inEveryView('unattributed'));
    expect(kindsAt('2026-10-01T14:00:00.000501+02:00')).toEqual(inEveryView('unattributed'));
  });

  it.each([
    ['verified', 'attributed'],
    ['unverified', 'attributed'],
    ['retired', 'unattributed'],
    ['expired', 'unattributed'],
    ['invalid_sig', 'unattributed'],
  ] as const)('a %s touch is %s', (registry_status, kind) => {
    expect(kinds([touch(1, '2026-09-30T12:00:00Z', { registry_status })])).toEqual(inEveryView(kind));
  });

  it.each(['click', 'referral'] as const)('ignores a %s without a known placement', (touch_type) => {
    const unknown = touch(1, '2026-09-30T12:00:00Z', { touch_type, placement_ref_id: null, credit_target: null });
    expect(kinds([unknown])).toEqual(inEveryView('unattributed'));
  });

  it('credits a referral to its placement', () => {
    expect(kinds([touch(1, '2026-09-30T12:00:00Z', { touch_type: 'referral' })])).toEqual(inEveryView('attributed'));
  });
});

describe('nurture touches', () => {
  it('leaves every view but first_touch unattributed on a nurture-only path', () => {
    const touches = [touch(1, '2026-09-29T12:00:00Z', NURTURE), touch(2, '2026-09-30T12:00:00Z', { ...NURTURE, ...BARE })];
    expect(shares('first_touch', touches)).toEqual([[1, 1_000_000]]);
    for (const view of N_VIEWS) expect(shares(view, touches)).toEqual([[null, 1_000_000]]);
    // Without a last touch there is nothing to compare the first one with.
    expect(credits(touches).map((row) => row.mixed_integrity)).toEqual([false, false, false, false, false]);
  });

  it('does not use the utm fallback when a nurture touch was tracked', () => {
    const touches = [touch(1, '2026-09-29T12:00:00Z', NURTURE), touch(2, '2026-09-30T12:00:00Z', UTM_ONLY)];
    expect(kinds(touches)).toEqual({ ...inEveryView('unattributed'), first_touch: 'attributed' });
  });

  it('can be the first touch but never earns a share elsewhere', () => {
    const touches = [touch(1, '2026-09-28T12:00:00Z', NURTURE), touch(2, '2026-09-29T12:00:00Z'), touch(3, '2026-09-30T12:00:00Z', NURTURE)];
    expect(shares('first_touch', touches)).toEqual([[1, 1_000_000]]);
    for (const view of N_VIEWS) expect(shares(view, touches)).toEqual([[2, 1_000_000]]);
  });
});

describe('utm fallback', () => {
  it('credits the latest utm_only touch in every view when nothing else was tracked', () => {
    const at = '2026-09-30T12:00:00Z';
    const touches = [touch(2, at, UTM_ONLY), touch(3, at, UTM_ONLY), touch(1, '2026-09-29T12:00:00Z', UTM_ONLY)];
    const rows = credits(touches);
    expect(rows.map((row) => row.view)).toEqual(ATTRIBUTION_VIEWS);
    for (const row of rows) {
      expect(row).toMatchObject({
        credit_kind: 'unregistered_utm',
        touch_id: id('touch', 3),
        source_bucket_id: null,
        placement_ref_id: null,
        campaign_id: null,
        ref_integrity: 'utm_only',
        mixed_integrity: false,
        credit_micros: 1_000_000,
      });
    }
  });

  it('does not depend on the registry status, which describes refs', () => {
    const utm = touch(1, '2026-09-30T12:00:00Z', { ...UTM_ONLY, registry_status: 'invalid_sig' });
    expect(kinds([utm])).toEqual(inEveryView('unregistered_utm'));
  });

  it('respects the window', () => {
    expect(kinds([touch(1, '2026-09-01T12:00:00Z', UTM_ONLY)])).toEqual(inEveryView('unregistered_utm'));
    expect(kinds([touch(1, '2026-09-01T11:59:59.999999Z', UTM_ONLY)])).toEqual(inEveryView('unattributed'));
    expect(kinds([touch(1, '2026-10-01T12:00:00.000001Z', UTM_ONLY)])).toEqual(inEveryView('unattributed'));
  });

  it('gives way to any tracked touch', () => {
    const touches = [touch(1, '2026-09-29T12:00:00Z'), touch(2, '2026-09-30T12:00:00Z', UTM_ONLY)];
    for (const view of ATTRIBUTION_VIEWS) expect(shares(view, touches)).toEqual([[1, 1_000_000]]);
  });

  it('replaces a retired touch', () => {
    const touches = [touch(1, '2026-09-30T12:00:00Z', { registry_status: 'retired' }), touch(2, '2026-09-29T12:00:00Z', UTM_ONLY)];
    expect(kinds(touches)).toEqual(inEveryView('unregistered_utm'));
  });
});

describe('relays', () => {
  it('credits the validated parent, not the clicked button', () => {
    const relay = touch(1, '2026-09-30T12:00:00Z', {
      touch_type: 'relay', placement_ref_id: id('placement', 1), credit_target: target(2), mixed_integrity: true,
    });
    for (const row of credits([relay])) {
      expect(row).toMatchObject({ ...target(2), credit_kind: 'attributed', touch_id: id('touch'), mixed_integrity: true });
    }
  });

  it('reports an unknown origin with its normal weight when the parent did not validate', () => {
    const relay = touch(2, '2026-09-29T12:00:00Z', { touch_type: 'relay', credit_target: null });
    const rows = credits([touch(1, '2026-09-28T12:00:00Z', onPlacement(2)), relay, touch(3, '2026-09-30T12:00:00Z', onPlacement(3))]);
    expect(rows.filter((row) => row.credit_kind === 'relay_origin_unknown')).toEqual([
      ['linear', 333_333],
      ['position_40_20_40', 200_000],
      // Weights 2^(-3/7), 2^(-2/7), 2^(-1/7) give 300923.55, 332246.54 and 366829.92 micros. Two micros are
      // missing, and this touch has the smallest remainder.
      ['time_decay_7d', 332_246],
    ].map(([view, credit_micros]) => ({
      org_id: id('org'),
      run_id: id('run'),
      program_id: id('program'),
      conversion_id: id('conversion'),
      view,
      credit_kind: 'relay_origin_unknown',
      touch_id: id('touch', 2),
      source_bucket_id: null,
      placement_ref_id: null,
      campaign_id: null,
      ref_integrity: 'signed_click',
      mixed_integrity: false,
      credit_micros,
    })));
    expect(kinds([relay])).toEqual(inEveryView('relay_origin_unknown'));
  });
});

describe('duplicate hops', () => {
  const signedAt = '2026-09-30T12:00:00Z';
  const pair = (bareAt: string, overrides: Partial<AttributionTouch> = {}) =>
    [touch(1, signedAt), touch(2, bareAt, { ...BARE, ...overrides })];
  const mixed = (touches: AttributionTouch[]) => new Set(credits(touches).map((row) => row.mixed_integrity));

  it.each(['signed_click', 'origin_signed'] as const)('drops a bare hop exactly 5 s after a %s one', (ref_integrity) => {
    const touches = [touch(1, signedAt, { ref_integrity }), touch(2, '2026-09-30T12:00:05Z', BARE)];
    for (const view of ATTRIBUTION_VIEWS) expect(shares(view, touches)).toEqual([[1, 1_000_000]]);
    expect(mixed(touches)).toEqual(new Set([false]));
  });

  it('keeps a bare touch 5.000001 s after the signed one, and marks the path as mixed', () => {
    const touches = pair('2026-09-30T12:00:05.000001Z');
    expect(shares('first_touch', touches)).toEqual([[1, 1_000_000]]);
    expect(shares('last_touch', touches)).toEqual([[2, 1_000_000]]);
    expect(shares('linear', touches)).toEqual([[1, 500_000], [2, 500_000]]);
    expect(mixed(touches)).toEqual(new Set([true]));
  });

  it('drops a bare hop exactly 5 s before the signed one, except from first_touch', () => {
    const touches = pair('2026-09-30T11:59:55Z');
    expect(shares('first_touch', touches)).toEqual([[2, 1_000_000]]);
    for (const view of N_VIEWS) expect(shares(view, touches)).toEqual([[1, 1_000_000]]);
    expect(mixed(touches)).toEqual(new Set([true]));
  });

  it('keeps a bare touch 5.000001 s before the signed one', () => {
    expect(shares('linear', pair('2026-09-30T11:59:54.999999Z'))).toEqual([[2, 500_000], [1, 500_000]]);
  });

  it('keeps a bare touch of another placement', () => {
    const touches = pair('2026-09-30T12:00:01Z', onPlacement(2));
    expect(shares('last_touch', touches)).toEqual([[2, 1_000_000]]);
    expect(mixed(touches)).toEqual(new Set([true]));
  });

  it('never merges two bare or two signed touches', () => {
    const at = '2026-09-30T12:00:01Z';
    expect(shares('linear', [touch(1, signedAt, BARE), touch(2, at, BARE)])).toEqual([[1, 500_000], [2, 500_000]]);
    expect(shares('linear', [touch(1, signedAt), touch(2, at)])).toEqual([[1, 500_000], [2, 500_000]]);
  });

  it('does not match two touches without a known clicked placement', () => {
    const relay = { touch_type: 'relay', placement_ref_id: null } as const;
    const touches = [touch(1, signedAt, relay), touch(2, '2026-09-30T12:00:01Z', { ...relay, ...BARE })];
    expect(shares('linear', touches)).toEqual([[1, 500_000], [2, 500_000]]);
  });

  it('only lets an eligible signed touch replace the bare one', () => {
    const touches = [touch(1, signedAt, { registry_status: 'expired' }), touch(2, '2026-09-30T12:00:01Z', BARE)];
    for (const view of ATTRIBUTION_VIEWS) expect(shares(view, touches)).toEqual([[2, 1_000_000]]);
  });

  it('removes duplicate hops before nurture touches', () => {
    const touches = [touch(1, signedAt, NURTURE), touch(2, '2026-09-30T12:00:01Z', BARE)];
    expect(kinds(touches)).toEqual({ ...inEveryView('unattributed'), first_touch: 'attributed' });
  });
});

describe('mixed integrity', () => {
  const crossing = [touch(1, '2026-09-29T12:00:00Z'), touch(2, '2026-09-30T12:00:00Z', BARE)];

  it('is a property of the conversion, whichever views were requested', () => {
    expect(credits(crossing, { views: ['linear'] }).map((row) => row.mixed_integrity)).toEqual([true, true]);
    expect(credits(crossing, { views: ['first_touch'] }).map((row) => row.mixed_integrity)).toEqual([true]);
  });

  it('does not tell edge-signed and origin-signed refs apart', () => {
    const touches = [touch(1, '2026-09-29T12:00:00Z'), touch(2, '2026-09-30T12:00:00Z', { ref_integrity: 'origin_signed' })];
    expect(credits(touches).some((row) => row.mixed_integrity)).toBe(false);
  });

  it('ignores a bare touch in the middle of the path', () => {
    const touches = [...crossing, touch(3, '2026-09-30T13:00:00Z')];
    expect(credits(touches).some((row) => row.mixed_integrity)).toBe(false);
  });

  it('marks only the rows of a touch that is mixed by itself', () => {
    const touches = [touch(1, '2026-09-29T12:00:00Z', { mixed_integrity: true }), touch(2, '2026-09-30T12:00:00Z')];
    expect(credits(touches, { views: ['linear'] }).map((row) => row.mixed_integrity)).toEqual([true, false]);
  });
});

describe("integrity_filter 'signed_only'", () => {
  const signedOnly = { integrity_filter: 'signed_only' } as const;

  it('keeps edge-signed and origin-signed touches and drops bare ones', () => {
    const touches = [
      touch(1, '2026-09-27T12:00:00Z', BARE),
      touch(2, '2026-09-28T12:00:00Z'),
      touch(3, '2026-09-29T12:00:00Z', { ref_integrity: 'origin_signed' }),
      touch(4, '2026-09-30T12:00:00Z', BARE),
    ];
    expect(shares('first_touch', touches, signedOnly)).toEqual([[2, 1_000_000]]);
    expect(shares('last_touch', touches, signedOnly)).toEqual([[3, 1_000_000]]);
    expect(shares('linear', touches, signedOnly)).toEqual([[2, 500_000], [3, 500_000]]);
    expect(credits(touches, signedOnly).some((row) => row.mixed_integrity)).toBe(false);
  });

  it('leaves bare-only and utm-only paths unattributed', () => {
    expect(kinds([touch(1, '2026-09-30T12:00:00Z', BARE)], signedOnly)).toEqual(inEveryView('unattributed'));
    expect(kinds([touch(1, '2026-09-30T12:00:00Z', UTM_ONLY)], signedOnly)).toEqual(inEveryView('unattributed'));
  });
});
