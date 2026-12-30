import { type Harness, idOf, type TenantName, TENANTS } from '../programs/_shared/testing';

// Test support for the cost routes. No route imports it.

/** The organization's second program. Only this tenant has one; it has no series. */
export const SECOND_PROGRAM = idOf('hive', 'program', { series_key: undefined });

/** A valid cash-only actual for October on the tenant's first source bucket. */
export function costBody(tenant: TenantName, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    program_id: idOf(tenant, 'program'),
    scope_kind: 'source_bucket',
    source_bucket_id: idOf(tenant, 'source_bucket'),
    period_start: '2026-10-01',
    period_end: '2026-10-31',
    entry_kind: 'actual',
    cash_cents: 1000,
    ...overrides,
  };
}

/** Moves a body from its bucket to the shared costs of `programId`. */
export const overhead = (programId: string) => ({ program_id: programId, scope_kind: 'shared_overhead', source_bucket_id: null });

export interface StoredEntry extends Record<string, unknown> {
  id: string;
  entry_kind: string;
  status: string;
  superseded_by_id: string | null;
  loaded_cents: number;
}

/** The tests of a file share a database, so each uses a drop key of its own and reads back only that. */
export const storedEntries = (harness: Harness, tenant: TenantName, dropKey: string) =>
  harness.sql<StoredEntry>(
    TENANTS[tenant].org_id,
    'select id, entry_kind, status, superseded_by_id, loaded_cents::float8 as loaded_cents from cost_entry where drop_key = $1 order by id',
    [dropKey],
  );

/** Every cost row and audit row of a tenant as text, so that two snapshots compare byte for byte. */
export const costState = (harness: Harness, tenant: TenantName) =>
  harness.sql(TENANTS[tenant].org_id, `
    select 'cost' as kind, id, t::text as row from cost_entry t
    union all select 'audit', id, t::text from audit_log t order by kind, id`);
