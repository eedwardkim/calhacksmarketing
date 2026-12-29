import { randomBytes } from 'node:crypto';
import { createApiKey } from '@waggle/auth';
import { SENDGRID_CONNECTOR_TYPE } from '@waggle/connectors-sendgrid';
import { encodeSignedRef, generateClickId } from '@waggle/contracts/ref-codec';
import { createIngestClient, flushOutbox } from '@waggle/conversion-sdk';
import { createIngestHarness, type GoldenTenant, type IngestHarness, loadTenant, randomKeyring } from '@waggle/ingest/testing/harness';
import {
  createSendgridSimulator, type OriginSimulator, type OriginSimulatorOptions, progressJourney, repeatableJourney, startOriginSimulator,
} from '@waggle/simulator';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { createSendgridWebhookHandler } from '../../../webhooks/sendgrid/[connectionId]/handler';
import { createIngestEventsHandler } from './handler';

// The simulated origins speak HTTP on localhost and deliver their outbox to the real handler and database.

const progress = loadTenant('org_hive_demo');
const repeating = loadTenant('org_non_hive');
const ring = randomKeyring();
const BROWSER = { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36' };
let now = new Date('2026-10-02T12:00:00.000Z');
let h: IngestHarness;
const running: OriginSimulator[] = [];

beforeAll(async () => {
  h = await createIngestHarness(inject('templateDatabase'), [progress, repeating]);
});
afterAll(() => h.close());
afterEach(async () => {
  await Promise.all(running.splice(0).map((origin) => origin.close()));
});

async function start(options: OriginSimulatorOptions): Promise<OriginSimulator> {
  const origin = await startOriginSimulator({ now: () => now, ...options });
  running.push(origin);
  return origin;
}

/** Sends everything in the outbox and returns the reason codes. */
async function deliver(origin: OriginSimulator, tenant: GoldenTenant): Promise<(string | null)[]> {
  const env = {
    ...h.env, INGEST_HMAC_KEYS_JSON: ring,
    CLICK_REF_ORIGIN_KEYS_JSON: { [tenant.orgId]: origin.keys.origin }, CLICK_REF_EDGE_KEYS_JSON: { [tenant.orgId]: origin.keys.edge },
  };
  const key = await createApiKey(h.db, ring, { orgId: tenant.orgId, actorUserId: tenant.userId, scope: 'ingest', programId: tenant.programId, connectorId: tenant.connectionId, expiresAt: null });
  const post = createIngestEventsHandler(() => ({ db: h.db, env, now: () => now }));
  const client = createIngestClient({
    baseUrl: 'https://core.example.invalid', apiKey: key.token, signingSecret: Buffer.from(key.signingSecret ?? []).toString('base64url'),
    programKey: tenant.programKey, fetch: ((input: string, init?: RequestInit) => post(new Request(input, init))) as typeof fetch, now: () => now,
  });
  return (await flushOutbox(origin.outbox, client)).results.map((result) => result.reason_code);
}

/** A browser that keeps cookies and never follows a redirect by itself. */
function browser(origin: OriginSimulator) {
  const jar = new Map<string, string>();
  return async (path: string, init: RequestInit = {}) => {
    const response = await fetch(new URL(path, origin.url), {
      redirect: 'manual', ...init, headers: { ...BROWSER, cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; '), ...(init.headers as Record<string, string>) },
    });
    for (const header of response.headers.getSetCookie()) {
      const [name = '', value = ''] = (header.split(';')[0] ?? '').split(/=(.*)/s);
      if (value === '') jar.delete(name);
      else jar.set(name, value);
    }
    return { status: response.status, location: response.headers.get('location'), body: await response.text() };
  };
}
async function signIn(visit: ReturnType<typeof browser>, user: string, next: string): Promise<void> {
  const page = await visit(`/login?next=${encodeURIComponent(next)}`, { method: 'POST', body: new URLSearchParams({ user }) });
  const link = /href="([^"]*attempt=[^"]*)"/.exec(page.body)?.[1] ?? '';
  expect((await visit(link)).status).toBe(303);
}
const ok = (count: number) => Array.from({ length: count }, () => 'ok');

describe('scripted journeys', () => {
  it('are accepted event by event for a tenant with progress', async () => {
    const origin = await start({ tenant: 'org_hive_demo' });
    const events = progressJourney({ tenant: origin.tenant, subjectKeys: origin.keys.subject, originUserId: 'scripted', startAt: new Date('2026-10-01T00:00:00Z') });
    expect(events.some(({ payload }) => 'state_action' in payload && payload.state_action === 'withdrawn')).toBe(true);
    await origin.outbox.transaction(async (tx) => events.forEach((event) => { tx.append(event); }));
    expect(await deliver(origin, progress)).toEqual(ok(events.length));

    const goal = origin.tenant.stages.find((stage) => stage.isPrimaryGoal)?.key;
    expect(await h.sql(progress.orgId, `select c.current_state from conversion c join program_stage s on s.org_id = c.org_id and s.id = c.stage_id where s.key = $1`, [goal])).toEqual([{ current_state: 'active' }]);
    const sections = origin.tenant.stages.flatMap((stage) => stage.sections.map((section) => section.key));
    expect(await h.sql(progress.orgId, `select completed_section_keys from conversion where cardinality(completed_section_keys) > 0`)).toEqual([{ completed_section_keys: sections }]);
  });

  it('are accepted for a tenant whose goal repeats', async () => {
    const origin = await start({ tenant: 'org_non_hive' });
    const events = repeatableJourney({ tenant: origin.tenant, subjectKeys: origin.keys.subject, originUserId: 'scripted', startAt: new Date('2026-10-01T00:00:00Z') });
    await origin.outbox.transaction(async (tx) => events.forEach((event) => { tx.append(event); }));
    expect(await deliver(origin, repeating)).toEqual(ok(events.length));
    const goal = origin.tenant.stages.find((stage) => stage.isPrimaryGoal)?.key;
    expect(await h.sql(repeating.orgId, `select c.instance_key, c.current_state from conversion c join program_stage s on s.org_id = c.org_id and s.id = c.stage_id where s.key = $1 order by 1`, [goal])).toEqual([
      { instance_key: 'order-1', current_state: 'active' }, { instance_key: 'order-2', current_state: 'reversed' },
    ]);
  });
});

describe('visitors in a browser', () => {
  it('are attributed through /r/, the cookie and touch.bound', async () => {
    const origin = await start({ tenant: 'org_hive_demo', policy: { privacyMode: 'M2', cookieMode: 'on' } });
    const visit = browser(origin);
    const click = await visit(`/r/${progress.refCode.toLowerCase()}`);
    expect(click.status).toBe(302);
    expect((await visit(click.location ?? '')).location).not.toContain('ref='); // the echoed cookie cleans the URL
    now = new Date(now.getTime() + 30_000);
    await signIn(visit, 'visitor-1', origin.tenant.landing.defaultPath);
    expect(await visit(`/stages/${origin.tenant.stages[0]?.key}`, { method: 'POST' })).toMatchObject({ status: 201 });

    expect(origin.outbox.events.map((event) => event.event_type)).toEqual(['arrival', 'touch.bound', 'stage.entered']);
    expect(await deliver(origin, progress)).toEqual(ok(3));
    expect(await h.sql(progress.orgId, 'select placement_ref_id, touch_class, ref_integrity, registry_status from touch')).toEqual([
      { placement_ref_id: progress.placementId, touch_class: 'click', ref_integrity: 'origin_signed', registry_status: 'verified' },
    ]);
    expect(await h.sql(progress.orgId, `select sum(origin_arrivals)::int as arrivals, sum(carry_hits)::int as carries from rollup_daily`)).toEqual([{ arrivals: 1, carries: 0 }]);
  });

  it('are attributed through inline_ref where the origin has neither /r/ nor touch.bound', async () => {
    const origin = await start({ tenant: 'org_non_hive' });
    const visit = browser(origin);
    expect((await visit(`/r/${repeating.refCode}`)).status).toBe(404);
    const ring = origin.keys.edge;
    const ref = encodeSignedRef({
      orgId: repeating.orgId, ref7: repeating.refCode, mintSource: 'edge', kid: ring.active_kid, key: Buffer.from(ring.keys[ring.active_kid]?.key_b64 ?? '', 'base64url'),
      tsUnix: now.getTime() / 1000, isNurture: false, clickId: generateClickId(),
    });
    const path = `${origin.tenant.landing.defaultPath}?ref=${ref}`;
    await visit(path);
    await signIn(visit, 'buyer-1', path);
    const goal = origin.tenant.stages.find((stage) => stage.isPrimaryGoal)?.key;
    // Without a cookie, the page that still shows the ref is the only carrier.
    const purchase = await visit(`/stages/${goal}?ref=${ref}`, { method: 'POST', body: JSON.stringify({ instance_key: 'order-9' }) });
    expect(purchase.status).toBe(201);

    expect(origin.outbox.events.map((event) => event.event_type)).toEqual(['stage.entered']);
    expect(await deliver(origin, repeating)).toEqual(['ok']);
    expect(await h.sql(repeating.orgId, 'select placement_ref_id, carried_by, ref_integrity from touch')).toEqual([
      { placement_ref_id: repeating.placementId, carried_by: 'inline_conversion', ref_integrity: 'signed_click' },
    ]);
    expect(await h.sql(repeating.orgId, `select 1 from event where event_type = 'arrival'`)).toEqual([]);
  });
});

describe('simulated mail deliveries', () => {
  it('verify against the stored key and lose every personal field on the way', async () => {
    const sendgrid = createSendgridSimulator({ now: () => now });
    await h.sql(repeating.orgId, `update connection set connector_type = $2, config_json = $3 where id = $1`, [
      repeating.connectionId, SENDGRID_CONNECTOR_TYPE, { sendgrid_public_key_pem: sendgrid.publicKeyPem, allowed_categories: ['autumn'] },
    ]);
    const post = createSendgridWebhookHandler(() => ({ db: h.db, env: { MESSAGE_HASH_KEY_B64: randomBytes(32).toString('base64') }, now: () => now }));
    const events = sendgrid.mailing({ recipients: 3, categories: ['autumn'] });
    const send = (delivery: ReturnType<typeof sendgrid.deliver>) =>
      post(new Request(`https://app.example.invalid/api/webhooks/sendgrid/${repeating.connectionId}`, { method: 'POST', ...delivery }), { params: Promise.resolve({ connectionId: repeating.connectionId }) });
    expect((await send(sendgrid.deliver(events))).status).toBe(200);
    expect((await send(sendgrid.deliver(events))).status).toBe(200);
    // Two deliveries and one bounce of a single message; opens and clicks are gone.
    expect(await h.sql(repeating.orgId, 'select 1 from message_hash_log')).toHaveLength(1);
    expect(await h.sql(repeating.orgId, `select count(*)::int as n from event_dedupe where dedupe_key = any($1)`, [events.map((event) => event.sg_event_id)])).toEqual([{ n: 3 }]);
    expect(JSON.stringify(await h.sql(repeating.orgId, 'select * from message_hash_log'))).not.toContain('example.invalid');
  });
});
