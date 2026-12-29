import type { HostStatus, LinkStatus, ProgramState, PublishedForm } from '@waggle/contracts/enums';
import { AuthGuardError } from '@waggle/contracts/errors';
import { type Database, withTenantTx } from '@waggle/db';
import { type Kysely, sql } from 'kysely';
import { programSupports } from '../../../programs/_shared/capabilities';
import { notFound } from '../../../programs/_shared/http';
import type { EdgeDestination } from './edge-urls';

export interface BindingRow {
  id: string;
  host_id: string;
  code: string;
  code_kind: 'canonical' | 'alias';
  status: LinkStatus;
  version: number;
  schedule_json: unknown;
  hostname: string;
  host_org_id: string | null;
  is_shared: boolean;
  host_status: HostStatus;
}

/** Everything that decides what a link looks like at the edge. Two equal snapshots mean the same entries. */
export interface PublishSnapshot {
  org: { id: string; slug: string };
  placement: {
    id: string;
    program_id: string;
    ref_code: string;
    status: LinkStatus;
    published_form: PublishedForm;
    is_nurture: boolean;
    retired_at: string | null;
  };
  programState: ProgramState;
  supportsEdgeWrap: boolean;
  supportsArrivalLogging: boolean;
  bindings: BindingRow[];
  destinations: EdgeDestination[];
}

/** `nowMs` is the clock of the database, read together with the program state that it dates. */
export function loadSnapshot(db: Kysely<Database>, orgId: string, id: string): Promise<{ snapshot: PublishSnapshot; nowMs: number }> {
  return withTenantTx(db, orgId, async (trx) => {
    // Edits lock this row first, so none of them can slip in between the queries below.
    const { retired_at, ...placement } = await trx
      .selectFrom('placement_ref')
      .select(['id', 'program_id', 'ref_code', 'status', 'published_form', 'is_nurture', 'retired_at'])
      .where('org_id', '=', orgId)
      .where('id', '=', id)
      .forShare()
      .executeTakeFirstOrThrow(notFound);
    const organization = await trx.selectFrom('organization').select(['id', 'slug', 'status']).where('id', '=', orgId).executeTakeFirst();
    if (organization?.status !== 'active') throw new AuthGuardError('forbidden', 'You do not have access to this.');
    const bindings = await trx
      .selectFrom('short_binding as b')
      .innerJoin('host as h', 'h.id', 'b.host_id')
      .select([
        'b.id', 'b.host_id', 'b.code', 'b.code_kind', 'b.status', 'b.version', 'b.schedule_json',
        'h.hostname', 'h.org_id as host_org_id', 'h.is_shared', 'h.status as host_status',
      ])
      .where('b.org_id', '=', orgId)
      .where('b.placement_ref_id', '=', id)
      .orderBy('b.id')
      .execute();
    const program = await trx
      .selectFrom('program')
      .select(['current_state', sql<number>`floor(extract(epoch from clock_timestamp()) * 1000)::bigint`.as('now_ms')])
      .where('org_id', '=', orgId)
      .where('id', '=', placement.program_id)
      .executeTakeFirstOrThrow(notFound);
    const destinations = await trx
      .selectFrom('destination')
      .select(['id', 'base_url', 'allowed_path_prefixes', 'landing_url_pattern', 'arrival_url_pattern'])
      .where('org_id', '=', orgId)
      .where('status', '=', 'active')
      .orderBy('id')
      .execute();
    const snapshot = {
      org: { id: organization.id, slug: organization.slug },
      placement: { ...placement, retired_at: retired_at?.toISOString() ?? null },
      programState: program.current_state,
      supportsEdgeWrap: await programSupports(trx, orgId, placement.program_id, 'supports_edge_wrap'),
      supportsArrivalLogging: await programSupports(trx, orgId, placement.program_id, 'supports_arrival_logging'),
      bindings,
      destinations,
    };
    return { snapshot, nowMs: program.now_ms };
  });
}
