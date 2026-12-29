import type { AttributionCreditTarget, AttributionTouch } from '@waggle/contracts/domain';
import type { RefIntegrity, RegistryStatus, TouchClass, TouchType } from '@waggle/contracts/enums';

/** A placement with the bucket and campaign it belongs to. */
export interface AttributionPlacementSnapshot {
  placement_ref_id: string;
  source_bucket_id: string;
  campaign_id: string | null;
}

/** A stored touch joined with the placement that was clicked and, for a relay, its validated parent. */
export interface AttributionTouchRow {
  id: string;
  subject_id: string;
  touch_type: TouchType;
  touch_class: TouchClass;
  placement_ref_id: string | null;
  ref_integrity: RefIntegrity;
  mixed_integrity: boolean;
  registry_status: RegistryStatus;
  is_nurture: boolean;
  arrived_at: string;
  clicked: AttributionPlacementSnapshot | null;
  parent: AttributionPlacementSnapshot | null;
}

/** ref_integrity and is_nurture of a stored relay are already those of its parent (V3 §3.4). */
export function toAttributionTouch(row: AttributionTouchRow): AttributionTouch {
  const { clicked: _clicked, parent: _parent, ...touch } = row;
  return { ...touch, credit_target: creditTargetOf(row) };
}

function creditTargetOf(row: AttributionTouchRow): AttributionCreditTarget | null {
  switch (row.touch_type) {
    case 'relay':
      return row.parent; // never the clicked button: without a valid parent the origin is unknown
    case 'utm_only':
      return null;
    case 'click':
    case 'referral':
      return row.clicked;
  }
}
