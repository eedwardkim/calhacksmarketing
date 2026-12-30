import { CLOCK_SKEW_MAX_S } from '@waggle/contracts/constants';
import type { CarriedBy, RefIntegrity, RegistryStatus, TouchClass, TouchType } from '@waggle/contracts/enums';
import type { Utm } from '@waggle/contracts/ingest';
import { isPgError, type TenantTx, withSavepoint } from '@waggle/db';
import { sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { disagreesOnNurture, isSigned, type Placement, type ResolvedRef, resolveRef } from './refs';
import { incrementRollup } from './rollups';
import type { BatchScope } from './scope';
import type { Subject } from './subjects';

export interface TouchInput {
  subject: Subject;
  /** Null for a hand-built URL that carries only UTM parameters. */
  ref: ResolvedRef | null;
  utm: Utm | null;
  via: string | null;
  hasReferrer: boolean;
  arrivedAt: string;
  occurredAt: string;
  carriedBy: CarriedBy;
  /** What the origin's registry snapshot said. Absent where the event does not carry it. */
  claimedNurture?: boolean;
}

export interface TouchFacts {
  touchType: TouchType;
  refIntegrity: RefIntegrity;
  registryStatus: RegistryStatus;
  isNurture: boolean;
  placement: Placement | null;
  linkVersionId: string | null;
  clickId: string | null;
  /** The parent that earns the credit of a relay (V3 §3.4). Null when `via` did not verify. */
  parent: ResolvedRef | null;
  mixedIntegrity: boolean;
}

/** `duplicate_click` means this subject already holds a touch for this very click. */
export type TouchOutcome = TouchClass | 'duplicate_click' | 'duplicate_touch';

export async function recordTouch(trx: TenantTx, scope: BatchScope, input: TouchInput): Promise<{ facts: TouchFacts; outcome: TouchOutcome }> {
  const facts = input.ref === null ? await describeUtmTouch(trx, scope, input) : await describeRefTouch(trx, scope, input, input.ref);
  const outcome = await insertTouch(trx, scope, input, facts);
  if (outcome === 'shared') {
    await incrementRollup(
      trx,
      { orgId: scope.orgId, program: scope.program, placement: facts.placement, occurredAt: input.occurredAt, clickOrigin: 'none', provenance: 'first_party' },
      ['shared_touches'],
    );
  }
  return { facts, outcome };
}

async function describeUtmTouch(trx: TenantTx, scope: BatchScope, input: TouchInput): Promise<TouchFacts> {
  const placement = await promotedPlacement(trx, scope, input.utm, input.arrivedAt);
  return {
    touchType: 'utm_only',
    refIntegrity: 'utm_only',
    registryStatus: placement ? 'verified' : 'unverified',
    isNurture: placement?.isNurture ?? false,
    placement,
    linkVersionId: null,
    clickId: null,
    parent: null,
    mixedIntegrity: false,
  };
}

/** The placement a UTM pair was promoted to, for touches from the rule's start on (V3 §2.2). */
async function promotedPlacement(trx: TenantTx, scope: BatchScope, utm: Utm | null, arrivedAt: string): Promise<Placement | null> {
  if (!utm?.source || !utm.medium) return null;
  const { rows } = await sql<{ id: string; source_bucket_id: string; campaign_id: string | null; is_nurture: boolean; is_retired: boolean }>`
    select p.id, p.source_bucket_id, p.campaign_id, p.is_nurture,
      (p.retired_at is not null and p.retired_at <= ${arrivedAt}::timestamptz) as is_retired
    from utm_match_rule r
    join placement_ref p on p.org_id = r.org_id and p.program_id = r.program_id and p.id = r.placement_ref_id
    where r.org_id = ${scope.orgId} and r.program_id = ${scope.program.id}
      and r.utm_source = ${utm.source} and r.utm_medium = ${utm.medium} and r.effective_from <= ${arrivedAt}::timestamptz
    order by r.effective_from desc
    limit 1
  `.execute(trx);
  const row = rows[0];
  if (!row || row.is_retired) return null;
  return { id: row.id, sourceBucketId: row.source_bucket_id, campaignId: row.campaign_id, isNurture: row.is_nurture };
}

async function describeRefTouch(trx: TenantTx, scope: BatchScope, input: TouchInput, button: ResolvedRef): Promise<TouchFacts> {
  if (disagreesOnNurture(button, input.claimedNurture)) scope.warnings.add('nurture_mismatch');
  const parent = input.via === null ? null : await resolveParent(trx, scope, input.via, button, input);
  if (input.via !== null && parent === null) scope.warnings.add('relay_origin_unknown');
  // The parent earns the credit, so its integrity and nurture flag are the ones that count.
  const credited = parent ?? button;
  return {
    touchType: input.via !== null ? 'relay' : input.hasReferrer ? 'referral' : 'click',
    refIntegrity: credited.integrity,
    registryStatus: button.placement ? 'verified' : 'unverified',
    isNurture: credited.isNurture,
    placement: button.placement,
    linkVersionId: button.linkVersionId,
    // touch_click_needs_placement: a click id is only unique within its placement.
    clickId: button.placement ? button.clickId : null,
    parent,
    mixedIntegrity: parent !== null && isSigned(parent.integrity) !== isSigned(button.integrity),
  };
}

/** One parent only. Every way a parent can be unusable has the same result, an unknown relay origin. */
async function resolveParent(trx: TenantTx, scope: BatchScope, via: string, button: ResolvedRef, at: TouchInput): Promise<ResolvedRef | null> {
  const resolved = await resolveRef(trx, scope, via, at);
  if (!resolved.ok || resolved.ref.placement === null) return null;
  // ref7 and not the full text: every click on the same link signs a different 44-character ref.
  return resolved.ref.ref7 === button.ref7 ? null : resolved.ref;
}

async function insertTouch(trx: TenantTx, scope: BatchScope, input: TouchInput, facts: TouchFacts): Promise<TouchOutcome> {
  const row = (touchClass: TouchClass) => ({
    org_id: scope.orgId,
    id: uuidv7(),
    program_id: scope.program.id,
    subject_id: input.subject.id,
    placement_ref_id: facts.placement?.id ?? null,
    link_version_id: facts.linkVersionId,
    parent_placement_ref_id: facts.parent?.placement?.id ?? null,
    parent_link_version_id: facts.parent?.linkVersionId ?? null,
    click_id: facts.clickId,
    touch_type: facts.touchType,
    touch_class: touchClass,
    click_origin: input.ref?.clickOrigin ?? 'none',
    carried_by: input.carriedBy,
    ref_integrity: facts.refIntegrity,
    mixed_integrity: facts.mixedIntegrity,
    registry_status: facts.registryStatus,
    is_nurture: facts.isNurture,
    utm_json: input.utm === null ? null : JSON.stringify(input.utm),
    arrived_at: input.arrivedAt,
    bound_at: input.occurredAt,
  });

  if (facts.clickId === null) {
    const inserted = await trx.insertInto('touch').values(row('click')).onConflict((oc) => oc.doNothing()).executeTakeFirst();
    return inserted.numInsertedOrUpdatedRows === 1n ? 'click' : 'duplicate_touch';
  }

  // V3 §3.4: the first subject owns the click, later ones hold a copied link. Only the unique indexes can
  // decide that without a race, and a unique violation aborts the transaction outside a savepoint.
  try {
    await withSavepoint(trx, 'sp_touch_click', () => trx.insertInto('touch').values(row('click')).execute());
    return 'click';
  } catch (error) {
    if (isPgError(error, '23505', 'uq_touch_subject_click')) return 'duplicate_click';
    if (!isPgError(error, '23505', 'uq_touch_single_click')) throw error;
  }
  try {
    await withSavepoint(trx, 'sp_touch_shared', () => trx.insertInto('touch').values(row('shared')).execute());
    return 'shared';
  } catch (error) {
    if (isPgError(error, '23505', 'uq_touch_subject_click')) return 'duplicate_click';
    throw error;
  }
}

/** Clock differences are normal, but nobody can bind a click that lies in the future. */
export function isAfterWithSkew(timestamp: string, reference: string): boolean {
  return Date.parse(timestamp) > Date.parse(reference) + CLOCK_SKEW_MAX_S * 1000;
}
