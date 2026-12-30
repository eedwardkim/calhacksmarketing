import { randomBytes } from 'node:crypto';
import type { EdgeBatchItem } from '@waggle/contracts/dtos';
import { parseWebEnv } from '@waggle/contracts/env';
import { verifySignedRef } from '@waggle/contracts/ref-codec';
import { createAppWebPool, createDb, type Database, withTenantTx } from '@waggle/db';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { idOf, readGolden, rowsOf, tenants } from './lib/fixtures';
import { publishToKv, startEdge, startOrigin } from './lib/edge-and-origin';
import { createTestSession } from '../../../packages/auth/src/testing/session';
import { recordEdgeClick } from './lib/reference-ingest';
import { visibleHtml } from './lib/html';
import { webEnvironment } from './lib/web-server';

const gf07 = readGolden<{ request: { path: string }; expected: { landing_path: string; rollup: object } }>('gf-07');
const tenant = tenants.hive;
const orgId = tenant.org_id;
const programId = idOf(tenant, 'program');
const placementId = idOf(tenant, 'placement_ref');
const hostname = rowsOf(tenant, 'host')[0]?.hostname as string;
const key = new Uint8Array(randomBytes(32));
const nowUnix = Math.floor(Date.now() / 1000);

let db: Kysely<Database>;
let origin: Awaited<ReturnType<typeof startOrigin>>;
let edge: Awaited<ReturnType<typeof startEdge>>;
beforeAll(async () => {
  db = createDb(createAppWebPool({ connectionString: inject('skeleton').appWebUrl, max: 2 }));
  origin = await startOrigin();
  const kv = await publishToKv(db, hostname, '7K3QXMT', `https://origin.example.invalid${gf07.expected.landing_path}`);
  edge = await startEdge({ kv, key, kid: 7 });
});
afterAll(async () => {
  await Promise.all([edge?.close(), origin?.close(), db?.destroy()]);
});

/** Follows redirects by hand, sending *.example.invalid to the matching local server. */
async function visit(path: string) {
  const hops: Response[] = [];
  let url = new URL(`https://${hostname}${path}`);
  for (;;) {
    const port = url.hostname === hostname ? edge.port : origin.port;
    const response = await rawRequest(port, url.hostname, `${url.pathname}${url.search}`);
    if (response.status !== 302) return { hops, final: response, url };
    hops.push(response);
    if (hops.length > 5) throw new Error('redirect loop');
    url = new URL(response.headers.get('location') ?? '');
  }
}

/** The queue delivers after the redirect was answered. */
async function queuedEvent(): Promise<EdgeBatchItem> {
  await vi.waitFor(() => expect(edge.queue).toHaveLength(1), { timeout: 5_000 });
  return edge.queue[0] as EdgeBatchItem;
}

describe('WS-1: a wrapped, signed click', () => {
  it('reaches the landing page in one hop and is counted once, at the edge', async () => {
    const { hops, final, url } = await visit(gf07.request.path);

    expect(final.status).toBe(200);
    expect(hops).toHaveLength(1);
    expect(hops[0]?.headers.get('cache-control')).toBe('no-store');
    expect(hops[0]?.headers.get('referrer-policy')).toBe('no-referrer');
    expect(hops[0]?.headers.get('set-cookie')).toBeNull();

    // No double hop: the origin saw the landing page once and never its own /r/ redirect.
    expect(url.pathname).toBe(gf07.expected.landing_path);
    expect(origin.visits).toHaveLength(1);
    expect(origin.visits.some((path) => path.startsWith('/r/'))).toBe(false);

    const ref = url.searchParams.get('ref') ?? '';
    expect(ref).toHaveLength(44);
    const options = { orgId, nowUnix, resolveKey: (source: string, kid: number) => (source === 'edge' && kid === 7 ? key : null) };
    const verified = verifySignedRef(ref, options);
    expect(verified).toMatchObject({ ok: true, ref7: '7K3QXMT', mintSource: 'edge', isNurture: false });
    expect(verifySignedRef(ref, { ...options, orgId: tenants.collision.org_id })).toEqual({ ok: false, code: 'bad_mac' });

    const item = await queuedEvent();
    expect(verified.ok && verified.clickId).toBe(item.click_id);
    expect(await recordEdgeClick(db, item)).toBe('accepted');
    expect(await recordEdgeClick(db, item)).toBe('duplicate'); // queue redelivery
  });

  it('stores edge_clicks = 1 and origin_arrivals = 0 in the program time zone', async () => {
    const rows = await withTenantTx(db, orgId, (trx) =>
      trx.selectFrom('rollup_daily').select(['placement_ref_id', 'edge_clicks', 'origin_arrivals', 'carry_hits', 'click_origin', 'provenance', 'day', 'cost_status', 'loaded_cents']).execute());
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(nowUnix * 1000);
    expect(rows).toEqual([{ placement_ref_id: placementId, ...gf07.expected.rollup, click_origin: 'edge_redirect', provenance: 'edge_measured', day, cost_status: 'uncosted', loaded_cents: null }]);
  });

  it('shows the click on the running Links page to a signed-in member, and nothing to anybody else', async () => {
    const page = async (headers: Record<string, string>) => {
      const response = await fetch(`${inject('skeleton').webUrl}/programs/${programId}/links`, { headers });
      expect(response.status).toBe(200);
      return visibleHtml(await response.text());
    };
    const member = rowsOf(tenant, 'membership')[0]?.user_id as string;
    const cookie = await createTestSession({ db, env: parseWebEnv(webEnvironment({ DATABASE_URL: inject('skeleton').appWebUrl })) }, member);
    const html = await page({ cookie });

    // One link, below its source bucket. Both show the click, neither shows a number that nobody measured.
    const rows = html.match(/<tr[^>]*data-row-kind="(?:source_bucket|placement_ref)"[\s\S]*?<\/tr>/g) ?? [];
    expect(rows.filter((row) => row.includes('data-row-kind="placement_ref"'))).toHaveLength(1);
    const clicked = rows.filter((row) => row.includes('data-column="edge_clicks"'));
    expect(clicked).toHaveLength(2);
    for (const row of clicked) {
      const cell = (name: string) => new RegExp(`data-column="${name}"[^>]*>(?:<span[^>]*>)*([^<]*)`).exec(row)?.[1];
      expect({ edge: cell('edge_clicks'), origin: cell('origin_arrivals'), mode: /data-click-origin-mode="(\w+)"/.exec(row)?.[1], goal: cell('goal'), cost: cell('cost_per_goal') })
        .toEqual({ edge: '1', origin: undefined, mode: 'edge', goal: '—', cost: '—' });
    }

    const signedOut = await page({});
    expect(signedOut).toContain('Sign in');
    expect(signedOut).not.toMatch(/data-row-kind|7K3QXMT/);
  });

  it('answers an unknown code with 404, mints nothing, and counts it without a tenant', async () => {
    edge.queue.length = 0;
    const { hops, final } = await visit('/ZZZZZZZ');
    expect({ status: final.status, hops: hops.length }).toEqual({ status: 404, hops: 0 });
    const item = await queuedEvent();
    expect(item).toMatchObject({ org_id: null, click_id: null });
    expect(await recordEdgeClick(db, item)).toBe('unknown_ref');
    expect(await db.selectFrom('edge_unknown_ref_daily').select('hit_count').execute()).toEqual([{ hit_count: 1 }]);
  });
});

/** node:http instead of fetch, which does not allow setting the Host header. */
async function rawRequest(port: number, host: string, path: string): Promise<Response> {
  const { request } = await import('node:http');
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path, headers: { Host: host } }, (res) => {
      res.resume();
      resolve(new Response(null, { status: res.statusCode ?? 0, headers: Object.entries(res.headersDistinct).flatMap(([name, values]) => (values ?? []).map((value): [string, string] => [name, value])) }));
    }).on('error', reject).end();
  });
}
