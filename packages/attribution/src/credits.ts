import { ATTRIBUTION_WINDOW_DAYS_ALLOWED, CREDIT_TOTAL_MICROS } from '@waggle/contracts/constants';
import type { AttributionCreditRow, AttributionInput } from '@waggle/contracts/domain';
import type { AttributionView } from '@waggle/contracts/enums';
import { toEpochMicros } from './instant';
import { groupTouchesBySubject, isSigned, resolveTouchPath, type TimedTouch, type TouchPath } from './touch-path';
import { allocateMicros, viewWeights } from './weights';

/** Stored on every attribution run. Change it together with any rule that can change a credit. */
export const ATTRIBUTION_MODEL_VERSION = 'waggle-attribution-v1';

const MICROS_PER_DAY = 86_400_000_000n;
const NO_TARGET = { source_bucket_id: null, placement_ref_id: null, campaign_id: null } as const;

type CreditKeys = Pick<AttributionCreditRow, 'org_id' | 'run_id' | 'program_id' | 'conversion_id' | 'view'>;

/**
 * Credits every active, funnel-eligible conversion in every requested view (V3 §3.4, §6). The credits of
 * one conversion and view always sum to CREDIT_TOTAL_MICROS.
 */
export function computeRunCredits(input: AttributionInput): AttributionCreditRow[] {
  if (!ATTRIBUTION_WINDOW_DAYS_ALLOWED.includes(input.window_days)) {
    throw new RangeError(`window_days must be one of ${ATTRIBUTION_WINDOW_DAYS_ALLOWED.join(', ')}`);
  }
  const windowMicros = BigInt(input.window_days) * MICROS_PER_DAY;
  const touchesBySubject = groupTouchesBySubject(input.touches, input.integrity_filter);
  const views = new Set(input.views);
  const { org_id, run_id, program_id } = input;

  const rows: AttributionCreditRow[] = [];
  for (const conversion of input.conversions) {
    if (conversion.current_state !== 'active' || !conversion.is_funnel_eligible) continue;
    const enteredAt = toEpochMicros(conversion.entered_at);
    const path = resolveTouchPath(touchesBySubject.get(conversion.subject_id) ?? [], enteredAt, windowMicros);
    const crossesIntegrity = firstAndLastCrossIntegrity(path);
    for (const view of views) {
      const keys = { org_id, run_id, program_id, conversion_id: conversion.id, view };
      const credited = creditedTouches(view, path);
      if (credited.length === 0) {
        rows.push(unattributedRow(keys));
        continue;
      }
      const ages = credited.map(({ arrivedAt }) => Number(enteredAt - arrivedAt));
      const micros = allocateMicros(viewWeights(view, ages));
      credited.forEach((timed, i) => rows.push(touchRow(keys, timed, crossesIntegrity, micros[i] as number)));
    }
  }
  return rows;
}

function creditedTouches(view: AttributionView, path: TouchPath): readonly TimedTouch[] {
  if (path.tracked.length === 0) return path.utmFallback ? [path.utmFallback] : [];
  if (view === 'first_touch') return path.tracked.slice(0, 1);
  if (view === 'last_touch') return path.nonNurture.slice(-1);
  return path.nonNurture;
}

/** A property of the conversion, so it does not depend on which views were requested. */
function firstAndLastCrossIntegrity(path: TouchPath): boolean {
  const first = path.tracked[0];
  const last = path.nonNurture.at(-1);
  return first !== undefined && last !== undefined && isSigned(first.touch) !== isSigned(last.touch);
}

function touchRow(
  keys: CreditKeys,
  { touch }: TimedTouch,
  crossesIntegrity: boolean,
  creditMicros: number,
): AttributionCreditRow {
  const base = {
    ...keys,
    touch_id: touch.id,
    ref_integrity: touch.ref_integrity,
    mixed_integrity: touch.mixed_integrity || crossesIntegrity,
    credit_micros: creditMicros,
  };
  if (touch.touch_type === 'utm_only') return { ...base, ...NO_TARGET, credit_kind: 'unregistered_utm' };
  if (touch.credit_target === null) return { ...base, ...NO_TARGET, credit_kind: 'relay_origin_unknown' };
  const { source_bucket_id, placement_ref_id, campaign_id } = touch.credit_target;
  return { ...base, source_bucket_id, placement_ref_id, campaign_id, credit_kind: 'attributed' };
}

function unattributedRow(keys: CreditKeys): AttributionCreditRow {
  return {
    ...keys,
    ...NO_TARGET,
    credit_kind: 'unattributed',
    touch_id: null,
    ref_integrity: null,
    mixed_integrity: false,
    credit_micros: CREDIT_TOTAL_MICROS,
  };
}
