import { INCOMPLETE_LIMIT_MAX, INCOMPLETE_SCAN_MAX } from '@waggle/contracts/constants';
import type { IncompleteBrowserItem, IncompleteResponseDto } from '@waggle/contracts/dtos';
import { withTenantTx } from '@waggle/db';
import { z } from 'zod';
import { ApiError } from '../../../lib/errors';
import type { IncompleteDeps, ProgramScope } from './access';
import { joinAttribution } from './attribution-join';
import { fetchIncomplete } from './origin-client';
import type { IncompleteQuery } from './request';

export interface ScanResult {
  items: IncompleteBrowserItem[];
  next_cursor: string | null;
  snapshot_at: string;
  /** Records of the origin that this scan looked at, matching or not. */
  loaded_count: number;
  total_incomplete_estimate: number | null;
  is_partial_scan: boolean;
}

/** Pages of the origin per scan. Together they hold INCOMPLETE_SCAN_MAX records. */
const MAX_PAGES = INCOMPLETE_SCAN_MAX / INCOMPLETE_LIMIT_MAX;

/**
 * Reads people from the origin until `maxItems` match or INCOMPLETE_SCAN_MAX records were loaded. The
 * origin may not know which source we filter by, so that filter runs here, on the joined records.
 */
export async function scanIncomplete(deps: IncompleteDeps, scope: ProgramScope, query: IncompleteQuery, maxItems: number): Promise<ScanResult> {
  const { source_bucket_key: source, stage_key, min_idle_hours } = query;
  const start = query.cursor === undefined ? { origin: undefined, skip: 0 } : decodeCursor(query.cursor);
  // Without a filter every record is a result, so there is no point in loading more than one page of them.
  const pageSize = source === undefined ? Math.min(maxItems, INCOMPLETE_LIMIT_MAX) : INCOMPLETE_LIMIT_MAX;

  const items: IncompleteBrowserItem[] = [];
  let { origin: cursor, skip } = start;
  let loaded = 0;
  let page: IncompleteResponseDto;
  let next: string | null;
  for (let pages = 1; ; pages += 1) {
    page = await fetchIncomplete(deps, scope, { stage_key, min_idle_hours, cursor, limit: pageSize });
    const joined = await join(deps, scope, page.items.slice(skip));
    let looked = 0;
    for (const { item, isUnattributed, isDecisionBlind } of joined) {
      if (items.length === maxItems) break;
      looked += 1;
      loaded += 1;
      if (isDecisionBlind) continue;
      if (source === undefined || (source === null ? isUnattributed : item.source_bucket_key === source)) items.push(item);
    }
    const isPageDone = looked === joined.length;
    next = isPageDone ? (page.next_cursor === null ? null : encodeCursor(page.next_cursor, 0)) : encodeCursor(cursor, skip + looked);
    const canGoOn = isPageDone && page.next_cursor !== null && items.length < maxItems && pages < MAX_PAGES;
    // An origin that repeats a cursor, or sends empty pages, would keep us here forever.
    if (!canGoOn || page.next_cursor === cursor || joined.length === 0) break;
    cursor = page.next_cursor ?? undefined;
    skip = 0;
  }

  const estimate = page.total_incomplete_estimate ?? null;
  return {
    items,
    next_cursor: next,
    snapshot_at: page.snapshot_at,
    loaded_count: loaded,
    total_incomplete_estimate: estimate,
    is_partial_scan: query.cursor !== undefined || next !== null || (estimate !== null && loaded < estimate),
  };
}

function join(deps: IncompleteDeps, { actor, programId }: ProgramScope, items: IncompleteResponseDto['items']) {
  if (items.length === 0) return [];
  return withTenantTx(deps.db, actor.orgId, (trx) => joinAttribution(trx, { orgId: actor.orgId, programId, now: deps.now() }, items));
}

/**
 * The origin's cursor points at the start of one of its pages. When our own page ends in the middle of one,
 * the next request has to read that page again and skip what was already looked at.
 */
const CursorSchema = z.strictObject({ o: z.string().min(1).nullable(), s: z.int().min(0).max(INCOMPLETE_LIMIT_MAX) });

function encodeCursor(origin: string | undefined, skip: number): string {
  return Buffer.from(JSON.stringify({ o: origin ?? null, s: skip })).toString('base64url');
}

function decodeCursor(cursor: string): { origin: string | undefined; skip: number } {
  try {
    const { o, s } = CursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    return { origin: o ?? undefined, skip: s };
  } catch {
    throw new ApiError(400, 'invalid_cursor', 'This page is no longer available. Load the list again.');
  }
}
