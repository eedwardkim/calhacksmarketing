import { withTenantTx } from '@waggle/db';
import { inTenant } from '@waggle/db/testing/seed';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createRateLimitPort } from './rate-limit';
import { type AuthHarness, createAuthHarness } from './testing/harness';

let h: AuthHarness;
beforeAll(async () => { h = await createAuthHarness(inject('templateDatabase'), { poolMax: 6 }); });
afterAll(() => h?.close());

describe('createRateLimitPort', () => {
  it('admits exactly the limit across concurrent callers and separate instances', async () => {
    const ports = [createRateLimitPort(h), createRateLimitPort(h)];
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => ports[i % 2]?.consume(h.a.orgId, 'burst', 7, 86_400)));
    expect(results.filter((result) => result?.allowed)).toHaveLength(7);
    for (const result of results.filter((entry) => !entry?.allowed)) {
      expect(result?.retryAfterSec).toBeGreaterThanOrEqual(1);
      expect(result?.retryAfterSec).toBeLessThanOrEqual(86_400);
    }
    const rows = await withTenantTx(h.db, h.a.orgId, (trx) => trx.selectFrom('rate_limit_bucket').select(['count', 'window_start', 'expires_at']).where('bucket_key', '=', 'burst').execute());
    expect(rows).toHaveLength(1);
    expect(rows[0]?.count).toBe(7);
    expect((rows[0]?.expires_at.getTime() ?? 0) - (rows[0]?.window_start.getTime() ?? 0)).toBe(86_400_000);
  });

  it('counts tenants, keys and windows apart', async () => {
    const port = createRateLimitPort(h);
    expect(await port.consume(h.a.orgId, 'k', 1, 86_400)).toEqual({ allowed: true, retryAfterSec: 0 });
    expect((await port.consume(h.a.orgId, 'k', 1, 86_400)).allowed).toBe(false);
    expect((await port.consume(h.b.orgId, 'k', 1, 86_400)).allowed).toBe(true);
    expect((await port.consume(h.a.orgId, 'other', 1, 86_400)).allowed).toBe(true);
    await inTenant(h.migrator, h.a.orgId, () => h.migrator.query(`update rate_limit_bucket set window_start = window_start - interval '1 day' where bucket_key = 'k'`));
    expect((await port.consume(h.a.orgId, 'k', 1, 86_400)).allowed).toBe(true);
  });

  it('rejects a limit or window that cannot work', async () => {
    const port = createRateLimitPort(h);
    for (const [limit, windowSec] of [[0, 60], [1.5, 60], [1, 0], [1, Number.NaN]] as const) {
      await expect(port.consume(h.a.orgId, 'k', limit, windowSec)).rejects.toThrow(RangeError);
    }
    await expect(port.consume(h.a.orgId, '', 1, 60)).rejects.toThrow(RangeError);
  });
});
