import { PROGRAM_STATES } from '@waggle/contracts/enums';
import type { EdgeBindingKvValue } from '@waggle/contracts/kv';
import { assertBindingCode } from '@waggle/edge-client';
import { unprocessable } from '../../../programs/_shared/http';
import { assertFallbackAllowed, resolveSchedule } from './edge-urls';
import type { BindingRow, PublishSnapshot } from './snapshot';

export interface PlannedBinding {
  row: BindingRow;
  value: EdgeBindingKvValue;
}

/**
 * The contract requires five URLs, but the edge never follows them for a retired link. The real ones are
 * not even read, so a broken schedule, destination or host name cannot keep a link alive.
 */
const RETIRED_SCHEDULE = Object.fromEntries(
  PROGRAM_STATES.map((state) => [state, { destination_url: 'https://retired.invalid/' }]),
) as EdgeBindingKvValue['schedule'];

/** Decides what the edge gets for every binding of the link, or refuses the link before anything is written. */
export function planBindings(snapshot: PublishSnapshot, fallbackUrl: string | null): PlannedBinding[] {
  const { org, placement, bindings, destinations } = snapshot;
  if (placement.status === 'active') assertFormPossible(snapshot);
  if (fallbackUrl !== null) assertFallbackAllowed(fallbackUrl, destinations);
  return bindings.map((row) => {
    const status = placement.status === 'active' ? row.status : 'retired';
    if (status === 'active') assertUsable(row, org.slug);
    const value = {
      v: row.version,
      org_id: org.id,
      program_id: placement.program_id,
      placement_ref_id: placement.id,
      ref_code: placement.ref_code,
      is_nurture: placement.is_nurture,
      status,
      retired_at: placement.retired_at,
      fallback_url: fallbackUrl,
      schedule: status === 'active' ? resolveSchedule(row.schedule_json, destinations) : RETIRED_SCHEDULE,
    };
    return { row, value };
  });
}

/** The database guarantees most of this at commit, but not that the program can still wrap links (V3 §2.1). */
function assertFormPossible({ placement, bindings, supportsEdgeWrap, supportsArrivalLogging }: PublishSnapshot): void {
  if (placement.published_form !== 'direct') {
    if (!bindings.some(({ status }) => status === 'active')) {
      throw unprocessable('binding_required', 'This link has no active short link to publish.');
    }
    if (!supportsEdgeWrap) throw unprocessable('edge_wrap_unsupported', 'This program has no active connection that supports short links.');
  }
  if (placement.published_form !== 'wrapped' && !supportsArrivalLogging) {
    throw unprocessable('arrival_logging_unsupported', 'This program has no active connection that logs arrivals.');
  }
}

function assertUsable(row: BindingRow, orgSlug: string): void {
  if (row.host_status !== 'active') throw unprocessable('host_unavailable', 'This short-link host is not available.');
  assertBindingCode(row.code, { isShared: row.is_shared, orgSlug });
}
