import { randomBytes } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { createApiKey } from '@waggle/auth';
import type { EventEnvelope } from '@waggle/contracts/ingest';
import {
  type BindingResult, bindPendingRefs, createArrivalHandler, createEventBuilders, createIngestClient, createLandingMiddleware, createRegistryClient,
  type EventOutcome, flushOutbox, type OriginProgramConfig,
} from '@waggle/conversion-sdk';
import { createRegistrySnapshotPort } from '@waggle/ingest';
import { ALL_CAPABILITIES, createIngestHarness, type IngestHarness, loadTenant, mintRef, randomKeyring } from '@waggle/ingest/testing/harness';
import { createTrafficClassifierPort } from '@waggle/traffic';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createRegistryHandler } from '../../registry/[programKey]/handler';
import { createIngestEventsHandler } from './handler';

// The tenant's side (the SDK) against the real wire handlers and a real database. Only the network is missing.

const demo = loadTenant('org_hive_demo');
const stageKey = demo.text('program_stage', 'key', 0);
const ORIGIN = 'https://origin.example.invalid';
const SDK_USER = 'user-7f3a';
const seed = randomBytes(32);
const ring = randomKeyring();
const subjectKeys = { active_version: 'v1', keys: { v1: { key_b64: randomBytes(32).toString('base64'), valid_from: '2026-01-01T00:00:00Z', verify_until: null } } };
let now = new Date('2026-10-01T12:10:00.000Z');
let h: IngestHarness;
let origin: Awaited<ReturnType<typeof startOrigin>>;

async function startOrigin() {
  const config: OriginProgramConfig = {
    orgId: demo.orgId, programId: demo.programId, programKey: demo.programKey, identityNamespace: 'origin',
    manifest: { ...demo.manifest, ...ALL_CAPABILITIES }, privacyMode: 'M2', cookieMode: 'on', allowBareFallback: true,
  };
  const key = (scope: 'registry' | 'ingest', connectorId: string | null) =>
    createApiKey(h.db, ring, { orgId: demo.orgId, actorUserId: demo.userId, scope, programId: demo.programId, connectorId, expiresAt: null });
  const [registryKey, ingestKey] = [await key('registry', null), await key('ingest', demo.connectionId)];

  const registryEnv = { REGISTRY_SIGNING_KID: 1, REGISTRY_SIGNING_PRIVATE_KEY_B64: seed.toString('base64'), CLICK_REF_EDGE_KEYS_JSON: h.env.CLICK_REF_EDGE_KEYS_JSON };
  const getRegistry = createRegistryHandler(() => ({ db: h.db, registry: createRegistrySnapshotPort({ db: h.db, env: registryEnv }) }));
  const postEvents = createIngestEventsHandler(() => ({ db: h.db, env: { ...h.env, INGEST_HMAC_KEYS_JSON: ring }, now: () => now }));
  const network = (async (input: string, init?: RequestInit) => {
    const request = new Request(input, init);
    const { pathname } = new URL(input);
    return pathname === '/v1/ingest/events' ? postEvents(request) : getRegistry(request, { params: Promise.resolve({ programKey: pathname.split('/').at(-1) ?? '' }) });
  }) as typeof fetch;

  const wire = { baseUrl: 'https://core.example.invalid', fetch: network, now: () => now };
  const registry = createRegistryClient({
    ...wire, apiKey: registryKey.token, config,
    publicKeys: { active_kid: 1, keys: { 1: { pub_b64: Buffer.from(ed25519.getPublicKey(seed)).toString('base64'), valid_from: '2026-01-01T00:00:00Z', verify_until: null } } },
  });
  const client = createIngestClient({ ...wire, apiKey: ingestKey.token, signingSecret: Buffer.from(ingestKey.signingSecret ?? []).toString('base64url'), programKey: demo.programKey });

  let queue: EventEnvelope[] = [];
  const outbox = { append: (event: EventEnvelope) => Promise.resolve(void queue.push(event)) };
  const originKeys = h.env.CLICK_REF_ORIGIN_KEYS_JSON[demo.orgId];
  if (!originKeys) throw new Error('no origin keys');
  const visitor = { config, registry: () => registry.current(), originKeys, cookieKeys: randomKeyring(), nodeEnv: 'production', hasConsent: () => true, now: () => now } as const;
  const classifier = createTrafficClassifierPort();
  return {
    registry,
    click: createArrivalHandler({ ...visitor, classifier, outbox, landing: { defaultPath: '/apply', allowedPathPrefixes: ['/apply'] } }),
    land: createLandingMiddleware({ ...visitor, classifier }),
    bind: (request: Request, originUserId = SDK_USER): Promise<BindingResult> =>
      bindPendingRefs(null, { originUserId, request, optedOut: false, occurredAt: now }, { ...visitor, subjectKeys, outbox: { append: (_tx, event) => outbox.append(event) } }),
    events: createEventBuilders({ config, subjectKeys }),
    enqueue: (...events: EventEnvelope[]) => void queue.push(...events),
    /** Delivers everything and returns [event type, outcome, reason] in order. */
    async flush() {
      const sent = queue;
      const settled: EventOutcome[] = [];
      await flushOutbox({ pending: (limit) => Promise.resolve(queue.slice(0, limit)), settle: (results) => Promise.resolve(void settled.push(...results)) }, client);
      queue = [];
      return settled.map((result, i) => [sent[i]?.event_type, result.outcome, result.reason_code]);
    },
  };
}

const visit = (path: string, cookie?: string | null) =>
  new Request(new URL(path, ORIGIN), { headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36', ...(cookie ? { cookie } : {}) } });
const cookieFrom = (response: Response) => response.headers.get('set-cookie')?.split(';')[0] ?? null;
const later = (seconds: number) => { now = new Date(now.getTime() + seconds * 1000); };
const counters = async () =>
  (await h.sql(demo.orgId, `select coalesce(sum(origin_arrivals), 0)::int as arrivals, coalesce(sum(edge_clicks), 0)::int as clicks, coalesce(sum(carry_hits), 0)::int as carries from rollup_daily`))[0];

beforeAll(async () => {
  h = await createIngestHarness(inject('templateDatabase'), [demo]);
  await h.setManifest(demo, ALL_CAPABILITIES);
  origin = await startOrigin();
});
afterAll(() => h.close());

describe('an origin on the SDK, end to end', () => {
  it('follows one visitor from the printed link to the conversion', async () => {
    expect(await origin.registry.refresh()).toBe('updated');
    expect(await origin.registry.refresh()).toBe('not_modified');

    const first = await origin.click(visit(`/r/${demo.refCode}`));
    const cookie = cookieFrom(first);
    const landing = new URL(first.headers.get('location') ?? '');
    const signedRef = landing.searchParams.get('ref') ?? '';
    expect([first.status, landing.origin, landing.pathname]).toEqual([302, ORIGIN, '/apply']);
    expect(signedRef).toMatch(new RegExp(`^${demo.refCode}\\.`));

    // The browser returned the cookie, so the ref leaves the address bar without another arrival.
    const stripped = await origin.land(visit(landing.pathname + landing.search, cookie));
    expect(stripped.kind === 'respond' && stripped.response.headers.get('location')).toBe(`${ORIGIN}/apply`);

    later(60);
    await origin.click(visit(`/r/${signedRef}`, cookie)); // the back button: the same click once more
    const bound = await origin.bind(visit('/account', cookie));
    expect(bound.setCookies.join()).toContain('Max-Age=0');
    origin.enqueue(origin.events.stageEntered({ originUserId: SDK_USER, occurredAt: now, payload: { stage_key: stageKey, state_action: 'entered' } }));

    expect(await origin.flush()).toEqual([
      ['arrival', 'done', 'ok'], ['arrival', 'done', 'ok'], ['touch.bound', 'done', 'ok'], ['stage.entered', 'done', 'ok'],
    ]);
    expect(await counters()).toEqual({ arrivals: 1, clicks: 0, carries: 1 });
    expect(await h.sql(demo.orgId, 'select placement_ref_id, link_version_id, touch_class, touch_type, click_origin, ref_integrity, registry_status, carried_by from touch')).toEqual([{
      placement_ref_id: demo.placementId, link_version_id: demo.linkVersionId, touch_class: 'click', touch_type: 'click',
      click_origin: 'origin_arrival', ref_integrity: 'origin_signed', registry_status: 'verified', carried_by: 'cookie',
    }]);
    expect(await h.sql(demo.orgId, 'select current_state from conversion')).toEqual([{ current_state: 'active' }]);

    // Signing in on a second device within the hour adds neither a touch nor a second carry hit.
    await origin.bind(visit('/account', cookie));
    expect(await origin.flush()).toEqual([['touch.bound', 'done', expect.stringMatching(/^duplicate/)]]);
    expect(await counters()).toEqual({ arrivals: 1, clicks: 0, carries: 1 });
    expect(await h.sql(demo.orgId, 'select 1 from touch')).toHaveLength(1);
  });

  it('trusts an edge click through the keys in the snapshot and does not count it again', async () => {
    const before = await counters();
    const ref = mintRef(h.env, demo, { at: now.toISOString() });
    const landed = await origin.land(visit(`/apply?ref=${ref}`));
    const cookie = landed.kind === 'continue' ? (landed.headers.get('set-cookie')?.split(';')[0] ?? null) : null;
    await origin.bind(visit(`/apply?ref=${ref}`, cookie), 'user-other');
    expect(await origin.flush()).toEqual([['touch.bound', 'done', 'ok']]);
    expect(await h.sql(demo.orgId, `select ref_integrity, click_origin from touch where click_origin = 'edge_redirect'`)).toEqual([{ ref_integrity: 'signed_click', click_origin: 'edge_redirect' }]);
    expect(await counters()).toEqual(before);
  });

  it('stops accepting a link once the refreshed snapshot retires it, exactly as core does', async () => {
    await h.sql(demo.orgId, `update placement_ref set status = 'retired', retired_at = $2 where id = $1`, [demo.placementId, now.toISOString()]);
    try {
      later(1);
      await origin.click(visit(`/r/${demo.refCode}`)); // the origin does not know yet
      expect(await origin.registry.refresh()).toBe('updated');
      const refused = await origin.click(visit(`/r/${demo.refCode}`));
      expect(refused.headers.get('location')).toBe(`${ORIGIN}/apply`);
      expect(await origin.flush()).toEqual([['arrival', 'dead', 'retired_ref']]);
    } finally {
      await h.sql(demo.orgId, `update placement_ref set status = 'active', retired_at = null where id = $1`, [demo.placementId]);
    }
  });

  it('forgets a person for good and never sends the id they have at the origin', async () => {
    origin.enqueue(...origin.events.subjectDeleted({ originUserId: SDK_USER, occurredAt: now, payload: { reason: 'erased', requested_at: now.toISOString() } }));
    later(1);
    origin.enqueue(origin.events.stageEntered({ originUserId: SDK_USER, occurredAt: now, payload: { stage_key: stageKey, state_action: 'entered' } }));
    expect(await origin.flush()).toEqual([['subject.deleted', 'done', 'ok'], ['stage.entered', 'dead', 'erased_subject_tombstoned']]);
    for (const table of ['event', 'subject', 'event_dedupe', 'erasure_tombstone']) {
      expect(JSON.stringify(await h.sql(demo.orgId, `select * from ${table}`)), table).not.toContain(SDK_USER);
    }
  });
});
