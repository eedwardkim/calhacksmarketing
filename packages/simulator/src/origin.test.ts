import {
  decodeSignedRef, encodeSignedRef, type EventEnvelope, EventEnvelopeSchema, generateClickId,
} from '@waggle/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONSENT_COOKIE, type OriginSimulator, type OriginSimulatorOptions, startOriginSimulator } from './origin';
import { SIMULATED_TENANTS } from './tenant';
import { type Browser, createBrowser } from './testing/browser';

const CLICKED_AT = '2026-10-01T12:00:00.000Z';
const running: OriginSimulator[] = [];
let nowMs = 0;
const advance = (ms: number) => void (nowMs += ms);

async function start(options: Partial<OriginSimulatorOptions> = {}): Promise<OriginSimulator> {
  const simulator = await startOriginSimulator({ tenant: SIMULATED_TENANTS.progressOrigin, now: () => new Date(nowMs), ...options });
  running.push(simulator);
  return simulator;
}

beforeEach(() => {
  nowMs = Date.parse(CLICKED_AT);
});
afterEach(async () => {
  const simulators = running.splice(0);
  await Promise.all(simulators.map((simulator) => simulator.close()));
  for (const event of simulators.flatMap(({ outbox }) => outbox.events)) expect(EventEnvelopeSchema.parse(event)).toEqual(event);
});

const COOKIES_ON = { policy: { privacyMode: 'M2', cookieMode: 'on' } } as const;
const ATTRIBUTION_COOKIE = /_ref$/;
const hasAttributionCookie = ({ jar }: Browser) => [...jar.keys()].some((name) => ATTRIBUTION_COOKIE.test(name));

function landingOf({ tenant }: OriginSimulator): string {
  return tenant.landing.defaultPath;
}
function refCodeOf({ tenant }: OriginSimulator): string {
  const placement = tenant.placements.find(({ isNurture }) => !isNurture);
  if (!placement) throw new Error('the fixture has no placement');
  return placement.refCode;
}
function goalOf({ tenant }: OriginSimulator): string {
  return tenant.stages.find(({ isPrimaryGoal }) => isPrimaryGoal)?.key ?? '';
}
function parameters(location: string | null): URLSearchParams {
  return new URL(location ?? '', 'http://localhost').searchParams;
}
type EventOf<Type extends EventEnvelope['event_type']> = Extract<EventEnvelope, { event_type: Type }>;
function payloadsOf<Type extends EventEnvelope['event_type']>({ outbox }: OriginSimulator, type: Type): EventOf<Type>['payload'][] {
  return outbox.events.filter(({ event_type }) => event_type === type).map(({ payload }) => payload as EventOf<Type>['payload']);
}
const typesOf = ({ outbox }: OriginSimulator) => outbox.events.map(({ event_type }) => event_type);

/** A ref that Waggle's edge would have minted for a wrapped link. */
function edgeRef({ tenant, keys }: OriginSimulator, refCode: string): string {
  const key = Buffer.from(keys.edge.keys['1']?.key_b64 ?? '', 'base64url');
  const clickId = generateClickId();
  return encodeSignedRef({ orgId: tenant.orgId, ref7: refCode, mintSource: 'edge', kid: 1, key, tsUnix: nowMs / 1000, isNurture: false, clickId });
}

describe('direct links on an origin with all capabilities', () => {
  it('follows a click from the printed code to the last stage', async () => {
    const simulator = await start(COOKIES_ON);
    const browser = createBrowser(simulator.url);
    expect(new URL(simulator.url).hostname).toBe('localhost');

    const arrival = await browser.get(`/r/${refCodeOf(simulator)}`);
    expect(arrival.status).toBe(302);
    const ref = parameters(arrival.location).get('ref') ?? '';
    expect(arrival.location).toBe(`${landingOf(simulator)}?ref=${ref}`);
    const signed = decodeSignedRef(ref);
    if (!signed.ok) throw new Error(signed.code);
    expect(signed).toMatchObject({ ref7: refCodeOf(simulator), mintSource: 'origin' });
    expect(hasAttributionCookie(browser)).toBe(true);
    expect(payloadsOf(simulator, 'arrival')).toEqual([
      expect.objectContaining({ ref, click_id: signed.clickId, click_origin: 'origin_arrival', carry: false, traffic_class: 'human', ref_integrity: 'origin_signed' }),
    ]);

    // The browser returned the cookie, so the URL can lose the ref.
    expect(await browser.get(arrival.location ?? '')).toMatchObject({ status: 302, location: landingOf(simulator) });
    const landing = await browser.get(landingOf(simulator));
    expect(landing.status).toBe(200);

    const link = await browser.requestLogin(landing, 'user-42');
    expect(await browser.get(link)).toMatchObject({ status: 303, location: landingOf(simulator) });
    expect(hasAttributionCookie(browser)).toBe(false);
    expect(payloadsOf(simulator, 'touch.bound')).toEqual([
      expect.objectContaining({ ref, click_id: signed.clickId, arrived_at: CLICKED_AT, ref_integrity: 'origin_signed', registry_status: 'verified' }),
    ]);
    expect((await browser.get(landingOf(simulator))).body).toContain('Signed in');

    const form = simulator.tenant.stages.find(({ sections }) => sections.length > 0);
    const [firstSection] = form?.sections ?? [];
    expect(await browser.post(`/stages/${form?.key}`)).toMatchObject({ status: 201 });
    expect(await browser.post(`/stages/${form?.key}/progress`, { completed_section_keys: [firstSection?.key] })).toMatchObject({ status: 201 });
    for (const state_action of ['entered', 'withdrawn', 'resubmitted']) {
      expect(await browser.post(`/stages/${goalOf(simulator)}`, { state_action })).toMatchObject({ status: 201 });
    }
    expect(typesOf(simulator)).toEqual([
      'arrival', 'touch.bound', 'stage.entered', 'stage.progress', 'stage.entered', 'stage.entered', 'stage.entered',
    ]);
    expect(payloadsOf(simulator, 'stage.progress')).toEqual([expect.objectContaining({ completed_section_keys: [firstSection?.key] })]);
    expect(payloadsOf(simulator, 'stage.entered').map(({ stage_key, state_action, inline_ref }) => [stage_key, state_action, inline_ref])).toEqual([
      [form?.key, 'entered', null], [goalOf(simulator), 'entered', null], [goalOf(simulator), 'withdrawn', null], [goalOf(simulator), 'resubmitted', null],
    ]);
    // One person all along, and nobody outside can tell who.
    const subjects = simulator.outbox.events.flatMap(({ payload }) => ('external_subject_id' in payload ? [payload.external_subject_id] : []));
    expect(new Set(subjects).size).toBe(1);
    expect(JSON.stringify(simulator.outbox.events)).not.toMatch(/user-42|@/);
    expect([simulator.refErrors, simulator.warnings]).toEqual([[], []]);
  });

  it('counts a signed ref that comes back to /r/ as carried, but not within five seconds', async () => {
    const simulator = await start(COOKIES_ON);
    const browser = createBrowser(simulator.url);
    const ref = parameters((await browser.get(`/r/${refCodeOf(simulator)}`)).location).get('ref') ?? '';
    const carried = () => payloadsOf(simulator, 'arrival').map(({ carry }) => carry);

    advance(5_000);
    expect(parameters((await browser.get(`/r/${ref}`)).location).get('ref')).toBe(ref);
    expect(carried()).toEqual([false]);
    advance(1_000);
    expect(parameters((await browser.get(`/r/${ref}`)).location).get('ref')).toBe(ref);
    expect(carried()).toEqual([false, true]);
    expect(new Set(payloadsOf(simulator, 'arrival').map(({ click_id }) => click_id)).size).toBe(1);
  });

  it('sends a retired code to the clean landing page and records no click', async () => {
    const simulator = await start(COOKIES_ON);
    const browser = createBrowser(simulator.url);
    const ref = parameters((await browser.get(`/r/${refCodeOf(simulator)}`)).location).get('ref') ?? '';
    advance(1_000);
    simulator.retireRef(refCodeOf(simulator));
    for (const code of [refCodeOf(simulator), refCodeOf(simulator).toLowerCase()]) {
      expect(await browser.get(`/r/${code}`)).toMatchObject({ status: 302, location: landingOf(simulator) });
    }
    expect(simulator.refErrors).toEqual(['retired_ref', 'retired_ref']);
    expect(payloadsOf(simulator, 'arrival')).toHaveLength(1);
    // The click from before the retirement still counts.
    expect(parameters((await browser.get(`/r/${ref}`)).location).get('ref')).toBe(ref);
  });

  it('sends an unreadable code to the landing page too', async () => {
    const simulator = await start();
    expect(await createBrowser(simulator.url).get('/r/not-a-ref')).toMatchObject({ status: 302, location: landingOf(simulator) });
    expect([simulator.refErrors, simulator.outbox.events]).toEqual([['invalid_ref'], []]);
  });

  it('drops a next= that names another host and keeps one that leads to an allowed page', async () => {
    const simulator = await start();
    const browser = createBrowser(simulator.url);
    const direct = `/r/${refCodeOf(simulator)}`;
    expect(await browser.get(`${direct}?next=%2F%2Fevil.example`)).toMatchObject({ status: 302, location: direct });
    const page = `${landingOf(simulator)}/faq`;
    const { location } = await browser.get(`${direct}?next=${encodeURIComponent(page)}`);
    expect(location?.startsWith(`${page}?ref=`)).toBe(true);
    expect(await browser.get(location ?? '')).toMatchObject({ status: 200 });
  });
});

describe('wrapped links', () => {
  it('bind the click that the edge has already counted, without counting it again', async () => {
    const simulator = await start(COOKIES_ON);
    const browser = createBrowser(simulator.url);
    const ref = edgeRef(simulator, refCodeOf(simulator));
    await browser.signIn(`${landingOf(simulator)}?ref=${ref}`, 'user-42');
    expect(typesOf(simulator)).toEqual(['touch.bound']);
    expect(payloadsOf(simulator, 'touch.bound')[0]).toMatchObject({ ref, ref_integrity: 'signed_click', registry_status: 'verified' });
  });
});

describe('sign-in without the cookie', () => {
  it.each([
    ['cookies switched off for the program', {}, {}],
    ['a browser that refuses the cookie', COOKIES_ON, { blocks: ATTRIBUTION_COOKIE }],
  ])('binds the ref that stayed in the URL with %s', async (_name, options, browserOptions) => {
    const simulator = await start(options);
    const browser = createBrowser(simulator.url, browserOptions);
    const target = (await browser.get(`/r/${refCodeOf(simulator)}`)).location ?? '';
    const ref = parameters(target).get('ref');
    expect(ref).not.toBeNull();
    const landing = await browser.get(target);
    expect(landing.status).toBe(200);
    expect(hasAttributionCookie(browser)).toBe(false);

    const link = await browser.requestLogin(landing, 'user-42');
    expect(await browser.get(link)).toMatchObject({ status: 303, location: landingOf(simulator) });
    expect(payloadsOf(simulator, 'touch.bound')).toEqual([expect.objectContaining({ ref })]);
  });

  it('binds a click of a visitor who is signed in already and cleans the URL', async () => {
    const simulator = await start();
    const browser = createBrowser(simulator.url);
    await browser.signIn(landingOf(simulator), 'user-42');
    const target = (await browser.get(`/r/${refCodeOf(simulator)}`)).location ?? '';
    expect(await browser.get(target)).toMatchObject({ status: 303, location: landingOf(simulator) });
    expect(payloadsOf(simulator, 'touch.bound')).toEqual([expect.objectContaining({ ref: parameters(target).get('ref'), carried_by: 'url' })]);
  });

  it('binds through the login state when the mailed link opens in another browser', async () => {
    const simulator = await start(COOKIES_ON);
    const phone = createBrowser(simulator.url);
    await phone.get((await phone.get(`/r/${refCodeOf(simulator)}`)).location ?? '');
    const link = await phone.requestLogin(await phone.get(landingOf(simulator)), 'user-42');

    advance(60_000);
    const laptop = createBrowser(simulator.url);
    expect(await laptop.get(link)).toMatchObject({ status: 303, location: landingOf(simulator) });
    expect((await laptop.get(landingOf(simulator))).body).toContain('Signed in');
    expect(payloadsOf(simulator, 'touch.bound')).toEqual([
      expect.objectContaining({ carried_by: 'login_state', arrived_at: CLICKED_AT }),
    ]);
    // The link works once.
    expect(await phone.get(link)).toMatchObject({ status: 400 });
  });

  it('never binds a person who has opted out', async () => {
    const simulator = await start(COOKIES_ON);
    const browser = createBrowser(simulator.url);
    const landing = await browser.get((await browser.get(`/r/${refCodeOf(simulator)}`)).location ?? '');
    expect(landing.status).toBe(302);
    await browser.signIn(landingOf(simulator), 'person-10');
    await browser.get((await browser.get(`/r/${refCodeOf(simulator)}`)).location ?? '');
    expect(payloadsOf(simulator, 'touch.bound')).toEqual([]);
    expect(hasAttributionCookie(browser)).toBe(false);
  });

  it('forgets pending refs on sign-out', async () => {
    const simulator = await start(COOKIES_ON);
    const browser = createBrowser(simulator.url);
    await browser.get(`/r/${refCodeOf(simulator)}`);
    expect(hasAttributionCookie(browser)).toBe(true);
    expect(await browser.post('/logout')).toMatchObject({ status: 303, location: landingOf(simulator) });
    expect([...browser.jar]).toEqual([]);
  });
});

describe('cookie consent', () => {
  it.each([
    ['no consent', {}, false, false],
    ['consent', {}, true, true],
    ['consent and Global Privacy Control', { 'Sec-GPC': '1' }, true, false],
  ])('%s', async (_name, headers, consents, isSet) => {
    const simulator = await start({ policy: { privacyMode: 'M2', cookieMode: 'consent_gated' } });
    const browser = createBrowser(simulator.url, { headers });
    if (consents) browser.jar.set(CONSENT_COOKIE, 'granted');
    const target = (await browser.get(`/r/${refCodeOf(simulator)}`)).location ?? '';
    const landing = await browser.get(target);
    expect(hasAttributionCookie(browser)).toBe(isSet);
    expect(landing.status).toBe(isSet ? 302 : 200);
    expect(payloadsOf(simulator, 'arrival')).toHaveLength(1);
  });
});

describe('stage endpoints', () => {
  it('answer only to signed-in people and only for what the program has', async () => {
    const simulator = await start();
    const browser = createBrowser(simulator.url);
    const form = simulator.tenant.stages.find(({ sections }) => sections.length > 0)?.key;
    expect(await browser.post(`/stages/${goalOf(simulator)}`)).toMatchObject({ status: 401 });
    expect(await browser.post(`/stages/${form}/progress`, { completed_section_keys: [] })).toMatchObject({ status: 401 });

    await browser.signIn(landingOf(simulator), 'user-42');
    expect(await browser.post('/stages/no_such_stage')).toMatchObject({ status: 404 });
    expect(await browser.post(`/stages/${goalOf(simulator)}/progress`, { completed_section_keys: [] })).toMatchObject({ status: 404 });
    expect(await browser.post(`/stages/${goalOf(simulator)}`, { instance_key: 'order-1' })).toMatchObject({ status: 400 });
    expect(await browser.post(`/stages/${goalOf(simulator)}`, { state_action: 'accepted' })).toMatchObject({ status: 400 });
    expect(await browser.post(`/stages/${form}/progress`, { completed_section_keys: ['an answer'] })).toMatchObject({ status: 400 });
    expect(simulator.outbox.events).toEqual([]);
  });
});

describe('an origin with inline conversions only', () => {
  const inline = { tenant: SIMULATED_TENANTS.repeatConversions };


  it('has no /r/, no progress and no /incomplete', async () => {
    const simulator = await start(inline);
    const browser = createBrowser(simulator.url);
    expect(await browser.get(`/r/${refCodeOf(simulator)}`)).toMatchObject({ status: 404 });
    await browser.signIn(landingOf(simulator), 'user-42');
    expect(await browser.post(`/stages/${goalOf(simulator)}/progress`, { completed_section_keys: [] })).toMatchObject({ status: 404 });
    expect(await browser.post('/incomplete')).toMatchObject({ status: 404 });
    expect(await browser.post('/incomplete/reminders')).toMatchObject({ status: 404 });
    expect(simulator.outbox.events).toEqual([]);
  });

  it('keeps the ref in the URL and sends it along with each conversion', async () => {
    const simulator = await start(inline);
    const browser = createBrowser(simulator.url);
    const ref = edgeRef(simulator, refCodeOf(simulator));
    const target = `${landingOf(simulator)}?ref=${ref}`;
    expect(await browser.signIn(target, 'user-42')).toMatchObject({ status: 303, location: target });
    expect(await browser.get(target)).toMatchObject({ status: 200 });
    expect(simulator.outbox.events).toEqual([]);

    const goal = goalOf(simulator);
    expect(await browser.post(`/stages/${goal}?ref=${ref}`)).toMatchObject({ status: 400 });
    expect(await browser.post(`/stages/${goal}?ref=${ref}`, { instance_key: 'order-1' })).toMatchObject({ status: 201 });
    expect(await browser.post(`/stages/${goal}`, { instance_key: 'order-2' })).toMatchObject({ status: 201 });
    expect(await browser.post(`/stages/${goal}`, { instance_key: 'order-2', state_action: 'reversed' })).toMatchObject({ status: 201 });

    expect(new Set(typesOf(simulator))).toEqual(new Set(['stage.entered']));
    expect(payloadsOf(simulator, 'stage.entered').map(({ instance_key, state_action, inline_ref }) => [instance_key, state_action, inline_ref])).toEqual([
      ['order-1', 'entered', { ref, via: null, arrived_at: CLICKED_AT }],
      ['order-2', 'entered', null],
      ['order-2', 'reversed', null],
    ]);
    expect(simulator.outbox.events.every(({ provenance }) => provenance === simulator.tenant.manifest.data_provenance_class)).toBe(true);
    expect(hasAttributionCookie(browser)).toBe(false);
  });
});
