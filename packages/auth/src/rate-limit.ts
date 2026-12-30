import type { RateLimitPort } from '@waggle/contracts';
import { type Database, type TenantTx, withTenantTx } from '@waggle/db';
import { type Kysely, sql } from 'kysely';

export interface RateLimitPortDeps {
  db: Kysely<Database>;
}

/**
 * Fixed windows in PostgreSQL, so the limit holds across replicas and survives scale-to-zero.
 * Use one bucket key per limit: two window lengths under one key would share a counter.
 */
export function createRateLimitPort({ db }: RateLimitPortDeps): RateLimitPort {
  return {
    consume: (orgId, bucketKey, limit, windowSec) =>
      withTenantTx(db, orgId, (trx) => consumeRateLimit(trx, orgId, bucketKey, limit, windowSec)),
  };
}

/** For callers already inside a tenant transaction. The hit is undone if that transaction rolls back. */
export async function consumeRateLimit(
  trx: TenantTx,
  orgId: string,
  bucketKey: string,
  limit: number,
  windowSec: number,
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  if (bucketKey === '') throw new RangeError('rate limit needs a bucket key');
  if (!isPositiveInt(limit) || !isPositiveInt(windowSec)) throw new RangeError('rate limit and window must be positive integers');
  // One statement decides and counts. At the cap the WHERE leaves the row untouched and returns nothing.
  const { rows } = await sql<{ allowed: boolean; retry_after: number }>`
    with win as (
      select to_timestamp(floor(extract(epoch from now()) / ${windowSec}::int) * ${windowSec}::int) as starts,
             make_interval(secs => ${windowSec}::int) as length
    ), hit as (
      insert into rate_limit_bucket (org_id, bucket_key, window_start, count, expires_at)
      select ${orgId}::uuid, ${bucketKey}, win.starts, 1, win.starts + win.length from win
      on conflict (org_id, bucket_key, window_start)
        do update set count = rate_limit_bucket.count + 1 where rate_limit_bucket.count < ${limit}::int
      returning count
    )
    select exists (select 1 from hit) as allowed,
           greatest(1, ceil(extract(epoch from win.starts + win.length - now())))::int as retry_after
    from win
  `.execute(trx);
  const row = rows[0];
  if (!row) throw new Error('rate limit query returned no row');
  return { allowed: row.allowed, retryAfterSec: row.allowed ? 0 : row.retry_after };
}

function isPositiveInt(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= 2_147_483_647;
}
