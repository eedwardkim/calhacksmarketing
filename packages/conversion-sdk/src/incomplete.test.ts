import {
  ApiErrorDtoSchema, type IncompleteRequestDto, type IncompleteResponseDto, type ReminderRequestDto, type ReminderResponseDto,
} from '@waggle/contracts';
import { v4 as uuidv4, v7 as uuidv7 } from 'uuid';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toBase64Url } from './bytes';
import {
  createIncompleteHandlers, INCOMPLETE_ASSERTION_HEADER, type IncompleteHandlerDeps, type IncompleteHandlers, type IncompleteWarning,
  verifyIncompleteAssertion,
} from './incomplete';
import { ORG_ID, OTHER_ORG_ID, programConfig, randomKey, webCryptoHmac } from './testing/fixtures';

const NOW = new Date('2026-10-01T12:00:00Z');
const NOW_S = NOW.getTime() / 1000;
const KID = 'assertion-1';
const SERVICE_TOKEN = toBase64Url(randomKey());
const encoder = new TextEncoder();

type Sign = (input: string) => Promise<Uint8Array>;

/** Web Crypto on purpose: a second implementation next to the one under test. */
async function createSigner(): Promise<{ rawPublicKey: Uint8Array; sign: Sign }> {
  const { publicKey, privateKey } = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  return {
    rawPublicKey: new Uint8Array(await crypto.subtle.exportKey('raw', publicKey)),
    sign: async (input: string) => new Uint8Array(await crypto.subtle.sign('Ed25519', privateKey, encoder.encode(input))),
  };
}

const signer = await createSigner();
const PUBLIC_KEY_B64 = toBase64Url(signer.rawPublicKey);
const HEADER = { alg: 'EdDSA', kid: KID, typ: 'JWT' };

const encode = (value: unknown) => toBase64Url(encoder.encode(JSON.stringify(value)));

function claims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: 'waggle-web', aud: 'waggle-origin-incomplete', jti: uuidv7(), sub: uuidv4(), org_id: ORG_ID,
    program_key: 'spring-launch', role: 'outreach', iat: NOW_S, exp: NOW_S + 60, ...overrides,
  };
}

async function assertion(payload: unknown = claims(), header: unknown = HEADER, sign: Sign = signer.sign): Promise<string> {
  const input = `${encode(header)}.${encode(payload)}`;
  return `${input}.${toBase64Url(await sign(input))}`;
}

function verify(token: string, now = NOW, config = { orgId: ORG_ID, programKey: 'spring-launch' }) {
  return verifyIncompleteAssertion(token, { config, assertionPublicKeyB64: PUBLIC_KEY_B64, expectedKid: KID, now });
}

describe('verifyIncompleteAssertion', () => {
  it('returns the claims of a genuine assertion', async () => {
    const expected = claims();
    expect(verify(await assertion(expected))).toEqual(expected);
    expect(verify(await assertion(expected, { alg: 'EdDSA', kid: KID }))).toEqual(expected);
  });

  it('compares the organization without regard to case', async () => {
    const token = await assertion(claims({ org_id: ORG_ID.toUpperCase() }));
    expect(verify(token)).not.toBeNull();
    expect(verify(token, NOW, { orgId: ORG_ID.toUpperCase(), programKey: 'spring-launch' })).not.toBeNull();
  });

  it.each<[string, Record<string, unknown>]>([
    ['alg none', { alg: 'none', kid: KID }],
    ['alg HS256', { alg: 'HS256', kid: KID }],
    ['alg ES256', { alg: 'ES256', kid: KID }],
    ['another spelling of the algorithm', { alg: 'eddsa', kid: KID }],
    ['no algorithm', { kid: KID }],
    ['a wrong kid', { alg: 'EdDSA', kid: 'assertion-2' }],
    ['no kid', { alg: 'EdDSA' }],
    ['a critical extension', { alg: 'EdDSA', kid: KID, crit: ['b64'], b64: false }],
    ['an empty list of critical extensions', { alg: 'EdDSA', kid: KID, crit: [] }],
  ])('rejects %s even with a valid Ed25519 signature', async (_name, header) => {
    expect(verify(await assertion(claims(), header))).toBeNull();
  });

  it('rejects an unsigned token', async () => {
    for (const alg of ['none', 'None', 'EdDSA']) {
      expect(verify(`${encode({ alg, kid: KID })}.${encode(claims())}.`), alg).toBeNull();
    }
  });

  it('rejects HS256 with the public key as the secret', async () => {
    for (const secret of [signer.rawPublicKey, encoder.encode(PUBLIC_KEY_B64)]) {
      for (const alg of ['HS256', 'EdDSA']) {
        const hmac = (input: string) => webCryptoHmac(secret, input);
        expect(verify(await assertion(claims(), { alg, kid: KID }, hmac)), alg).toBeNull();
      }
    }
  });

  it('rejects tampered claims, a tampered header and the signature of another key', async () => {
    const original = claims({ program_key: 'autumn-launch' });
    const [header, , signature] = (await assertion(original)).split('.');
    expect(verify(`${header}.${encode({ ...original, program_key: 'spring-launch' })}.${signature}`)).toBeNull();

    const [, payload, otherSignature] = (await assertion(claims(), { alg: 'EdDSA', kid: 'assertion-2' })).split('.');
    expect(verify(`${encode(HEADER)}.${payload}.${otherSignature}`)).toBeNull();

    expect(verify(await assertion(claims(), HEADER, (await createSigner()).sign))).toBeNull();
  });

  it.each<[string, Record<string, unknown>]>([
    ['a longer lifetime', { exp: NOW_S + 61 }],
    ['a shorter lifetime', { exp: NOW_S + 59 }],
    ['no expiry', { exp: undefined }],
    ['a text issue time', { iat: String(NOW_S) }],
    ['a fractional issue time', { iat: NOW_S + 0.5, exp: NOW_S + 60.5 }],
    ['another issuer', { iss: 'waggle-worker' }],
    ['another audience', { aud: 'waggle-origin' }],
    ['a list of audiences', { aud: ['waggle-origin-incomplete'] }],
    ['the owner role', { role: 'owner' }],
    ['the admin role', { role: 'admin' }],
    ['the reviewer role', { role: 'reviewer' }],
    ['another organization', { org_id: OTHER_ORG_ID }],
    ['another program', { program_key: 'autumn-launch' }],
    ['a jti that is not a UUIDv7', { jti: uuidv4() }],
    ['no jti', { jti: undefined }],
    ['a subject that is not a UUID', { sub: 'operator' }],
    ['a claim outside the contract', { scope: 'all' }],
  ])('rejects %s', async (_name, change) => {
    expect(verify(await assertion(claims(change)))).toBeNull();
  });

  it('allows the clock skew on both sides and nothing beyond it', async () => {
    const token = await assertion();
    const at = (offsetSeconds: number) => verify(token, new Date((NOW_S + offsetSeconds) * 1000));
    expect(at(-300)).not.toBeNull();
    expect(at(-300.001), 'issued in the future').toBeNull();
    expect(at(360)).not.toBeNull();
    expect(at(360.001), 'expired').toBeNull();
  });

  it('rejects anything that is not a compact JWS', async () => {
    const token = await assertion();
    const notJson = `${encode(HEADER)}.${toBase64Url(encoder.encode('claims'))}`;
    const malformed = [
      '', '.', '..', 'token', token.split('.').slice(0, 2).join('.'), `${token}.`, `${token}==`, `${token} `, ` ${token}`,
      `${notJson}.${toBase64Url(await signer.sign(notJson))}`,
    ];
    for (const text of malformed) expect(verify(text), text).toBeNull();
  });
});

const person: IncompleteResponseDto['items'][number] = {
  identity_namespace: 'origin.example', external_subject_id: `v1_${'ab'.repeat(32)}`, email: 'person@example.invalid', first_name: 'Synthetic',
  stage_key: 'started', completed_section_keys: ['profile'], total_sections: 4, furthest_section_label: 'Profile',
  last_active_at_hour: '2026-09-28T09:00:00Z', idle_hours: 75,
};
const page: IncompleteResponseDto = { items: [person], next_cursor: 'next', snapshot_at: '2026-10-01T11:59:58.123Z', total_incomplete_estimate: 12 };
const reminder: ReminderRequestDto = {
  idempotency_key: uuidv4(), dry_run: true, template_key: 'deadline', holdout_percent: 10, is_final_deadline: false,
  campaign_key: 'deadline_week', max_recipients: 100,
};
const run: ReminderResponseDto = {
  run_id: uuidv7(), idempotency_key: reminder.idempotency_key, dry_run: true, status: 'preview', reason_code: null,
  counts: { eligible: 5, skipped_cooldown: 1, skipped_cap: 0, skipped_opted_out: 1, skipped_terminal: 0, holdout_assigned: 0, queued_for_send: 0 },
};

type Endpoint = keyof IncompleteHandlers;
const ENDPOINTS: Endpoint[] = ['incomplete', 'reminders'];
const VALID_BODY: Record<Endpoint, object> = { incomplete: {}, reminders: reminder };

function harness(overrides: Partial<IncompleteHandlerDeps> = {}) {
  /** Every use of the origin's data, in order. */
  const calls: string[] = [];
  const queries: IncompleteRequestDto[] = [];
  const reminders: ReminderRequestDto[] = [];
  const warnings: IncompleteWarning[] = [];
  const { manifest, ...config } = programConfig();
  const handlers = createIncompleteHandlers({
    config: { ...config, manifest: { ...manifest, supports_incomplete_pii_lookup: true, supports_origin_reminders: true } },
    serviceToken: SERVICE_TOKEN,
    assertionPublicKeyB64: PUBLIC_KEY_B64,
    expectedKid: KID,
    isReviewWindowActive: async () => { calls.push('review_window'); return false; },
    listIncomplete: async (query) => { calls.push('lookup'); queries.push(query); return page; },
    sendReminders: async (request) => { calls.push('send'); reminders.push(request); return run; },
    now: () => NOW,
    onWarning: (warning) => warnings.push(warning),
    ...overrides,
  });
  return { handlers, calls, queries, reminders, warnings };
}

interface RequestParts {
  method?: string;
  body?: BodyInit | null;
  headers?: Record<string, string | undefined>;
}

/** Fully authorized unless a header is replaced, or removed with undefined. */
async function send(handlers: IncompleteHandlers, endpoint: Endpoint, parts: RequestParts = {}): Promise<Response> {
  const headers = new Headers();
  const all = { Authorization: `Bearer ${SERVICE_TOKEN}`, [INCOMPLETE_ASSERTION_HEADER]: await assertion(), ...parts.headers };
  for (const [name, value] of Object.entries(all)) if (value !== undefined) headers.set(name, value);
  const { method = 'POST', body = JSON.stringify(VALID_BODY[endpoint]) } = parts;
  const init = { method, headers, body: method === 'POST' ? body : null, duplex: 'half' };
  return handlers[endpoint](new Request(`https://origin.example/${endpoint}`, init));
}

const sendJson = (handlers: IncompleteHandlers, endpoint: Endpoint, body: unknown) => send(handlers, endpoint, { body: JSON.stringify(body) });

async function errorCode(response: Response): Promise<string> {
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('Pragma')).toBe('no-cache');
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  return ApiErrorDtoSchema.parse(await response.json()).error.code;
}

describe('POST /incomplete', () => {
  it('answers an authorized query and applies the default limit', async () => {
    const { handlers, queries, calls, warnings } = harness();
    const response = await sendJson(handlers, 'incomplete', { stage_key: 'started', min_idle_hours: 48, cursor: 'c1' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(page);
    expect(response.headers.get('Content-Type')).toMatch(/^application\/json/);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Pragma')).toBe('no-cache');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(queries).toEqual([{ stage_key: 'started', min_idle_hours: 48, cursor: 'c1', limit: 50 }]);
    expect(calls).toEqual(['review_window', 'lookup']);
    expect(warnings).toEqual([]);
  });

  it.each([
    ['2026-09-28T09:59:59.999Z', '2026-09-28T09:00:00Z'],
    ['2026-09-28T09:15:30.123456Z', '2026-09-28T09:00:00Z'],
    ['2026-09-28T00:10:00+05:30', '2026-09-27T18:00:00Z'],
  ])('truncates the last activity %s to the UTC hour', async (stored, sent) => {
    const { handlers } = harness({ listIncomplete: async () => ({ ...page, items: [{ ...person, last_active_at_hour: stored }] }) });
    const body = await (await send(handlers, 'incomplete')).text();
    expect(JSON.parse(body)).toEqual({ ...page, items: [{ ...person, last_active_at_hour: sent }] });
    expect(body).not.toContain(stored);
  });

  it.each<[string, () => unknown]>([
    ['an extra personal field on a person', () => ({ ...page, items: [person, { ...person, phone_number: 'leaked-value' }] })],
    ['an extra field on the page', () => ({ ...page, debug: { row: 'leaked-value' } })],
    ['a time without an offset', () => ({ ...page, items: [{ ...person, last_active_at_hour: '2026-09-28T09:00:00' }] })],
    ['more people than the contract allows', () => ({ ...page, items: Array.from({ length: 101 }, () => person) })],
    ['no page at all', () => null],
  ])('sends nothing when the store returns %s', async (_name, result) => {
    const { handlers, warnings } = harness({ listIncomplete: async () => result() as IncompleteResponseDto });
    const response = await send(handlers, 'incomplete');
    const text = await response.clone().text();
    expect(response.status).toBe(500);
    expect(await errorCode(response)).toBe('internal_error');
    for (const secret of ['leaked-value', 'phone_number', person.email]) expect(text).not.toContain(secret);
    expect(warnings).toEqual(['invalid_origin_response']);
  });

  it.each(['subject_id', 'subject_ids', 'source_bucket', 'placement_ref', 'campaign', 'utm_source', 'utm_campaign', 'email', '__proto__'])(
    'refuses the filter %s',
    async (filter) => {
      const { handlers, calls } = harness();
      const response = await send(handlers, 'incomplete', { body: `{"stage_key":"started","${filter}":"echoed-value"}` });
      const text = await response.clone().text();
      expect(response.status).toBe(400);
      expect(await errorCode(response)).toBe('forbidden_filter');
      expect(text).not.toContain('echoed-value');
      expect(calls).not.toContain('lookup');
    },
  );

  it('reports a forbidden filter even when another field is invalid', async () => {
    const response = await sendJson(harness().handlers, 'incomplete', { subject_id: 'x', limit: 0 });
    expect(await errorCode(response)).toBe('forbidden_filter');
  });

  it.each<[string, BodyInit | null]>([
    ['no body', null],
    ['malformed JSON', '{"limit":'],
    ['a list', '[]'],
    ['null', 'null'],
    ['a limit above the maximum', '{"limit":101}'],
    ['a text limit', '{"limit":"50"}'],
    ['negative idle hours', '{"min_idle_hours":-1}'],
    ['bytes that are not UTF-8', Uint8Array.of(0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d)],
  ])('refuses %s', async (_name, body) => {
    const { handlers, calls } = harness();
    const response = await send(handlers, 'incomplete', { body });
    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe('invalid_request');
    expect(calls).not.toContain('lookup');
  });
});

describe('POST /incomplete/reminders', () => {
  it('hands an authorized request to the origin', async () => {
    const { handlers, reminders, calls } = harness();
    const response = await send(handlers, 'reminders');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(run);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(reminders).toEqual([reminder]);
    expect(calls).toEqual(['review_window', 'send']);
  });

  it('refuses recipients or sources chosen by the caller', async () => {
    for (const filter of ['subject_ids', 'emails', 'source_bucket']) {
      const { handlers, calls } = harness();
      const response = await sendJson(handlers, 'reminders', { ...reminder, [filter]: ['x'] });
      expect(response.status, filter).toBe(400);
      expect(await errorCode(response), filter).toBe('forbidden_filter');
      expect(calls, filter).not.toContain('send');
    }
  });

  it('refuses a holdout on the final deadline and too many recipients', async () => {
    for (const change of [{ is_final_deadline: true }, { max_recipients: 2001 }, { idempotency_key: 'again' }]) {
      const { handlers, calls } = harness();
      const response = await sendJson(handlers, 'reminders', { ...reminder, ...change });
      expect(response.status).toBe(400);
      expect(await errorCode(response)).toBe('invalid_request');
      expect(calls).not.toContain('send');
    }
  });

  it('never passes on recipients', async () => {
    const { handlers, warnings } = harness({ sendReminders: async () => ({ ...run, recipients: [person.email] }) });
    const response = await send(handlers, 'reminders');
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain(person.email);
    expect(warnings).toEqual(['invalid_origin_response']);
  });
});

describe.each(ENDPOINTS)('guards of %s', (endpoint) => {
  afterEach(() => vi.restoreAllMocks());

  it('gives the same answer to every failed authentication and touches no data', async () => {
    const { handlers, calls } = harness();
    const { calls: blankCalls, handlers: blankToken } = harness({ serviceToken: '' });
    const responses = [
      await send(handlers, endpoint, { headers: { Authorization: undefined } }),
      await send(handlers, endpoint, { headers: { Authorization: 'Bearer' } }),
      await send(handlers, endpoint, { headers: { Authorization: SERVICE_TOKEN } }),
      await send(handlers, endpoint, { headers: { Authorization: `Basic ${SERVICE_TOKEN}` } }),
      await send(handlers, endpoint, { headers: { Authorization: `Bearer ${SERVICE_TOKEN}x` } }),
      await send(handlers, endpoint, { headers: { Authorization: `Bearer ${SERVICE_TOKEN.slice(0, -1)}` } }),
      await send(handlers, endpoint, { headers: { Authorization: `Bearer ${toBase64Url(randomKey())}` } }),
      await send(handlers, endpoint, { headers: { [INCOMPLETE_ASSERTION_HEADER]: undefined } }),
      await send(handlers, endpoint, { headers: { [INCOMPLETE_ASSERTION_HEADER]: await assertion(claims({ role: 'owner' })) } }),
      await send(handlers, endpoint, { headers: { [INCOMPLETE_ASSERTION_HEADER]: await assertion(claims({ iat: NOW_S - 600, exp: NOW_S - 540 })) } }),
      await send(blankToken, endpoint, { headers: { Authorization: 'Bearer ' } }),
    ];
    expect(responses.map((response) => response.status)).toEqual(responses.map(() => 401));
    const bodies = await Promise.all(responses.map((response) => response.clone().text()));
    expect(new Set(bodies).size).toBe(1);
    expect(await errorCode(responses[0]!)).toBe('unauthorized');
    expect([...calls, ...blankCalls]).toEqual([]);
  });

  it('is closed during a review window, whatever the body says', async () => {
    const { handlers, calls } = harness({ isReviewWindowActive: async () => true });
    for (const body of [JSON.stringify(VALID_BODY[endpoint]), '{"subject_id":"x"}', 'not json']) {
      const response = await send(handlers, endpoint, { body });
      expect(response.status).toBe(403);
      expect(await errorCode(response)).toBe('review_window_active');
    }
    expect(calls).toEqual([]);
  });

  it('stays closed when the review window is unknown', async () => {
    const failing = harness({ isReviewWindowActive: () => Promise.reject(new Error('database down')) });
    expect((await send(failing.handlers, endpoint)).status).toBe(500);
    const empty = harness({ isReviewWindowActive: async () => undefined as unknown as boolean });
    expect((await send(empty.handlers, endpoint)).status).toBe(403);
    expect([...failing.calls, ...empty.calls]).toEqual([]);
  });

  it('accepts POST only', async () => {
    const { handlers, calls } = harness();
    for (const method of ['GET', 'PUT', 'DELETE']) {
      const response = await send(handlers, endpoint, { method });
      expect(response.status, method).toBe(405);
      expect(response.headers.get('Allow'), method).toBe('POST');
      expect(await errorCode(response), method).toBe('method_not_allowed');
    }
    expect(calls).toEqual([]);
  });

  it('does not exist without the capability', async () => {
    const { handlers, calls } = harness({ config: programConfig() });
    const response = await send(handlers, endpoint);
    expect(response.status).toBe(404);
    expect(await errorCode(response)).toBe('not_found');
    expect(calls).toEqual([]);
  });

  it('depends on its own capability only', async () => {
    const config = programConfig();
    const manifest = {
      ...config.manifest,
      supports_incomplete_pii_lookup: endpoint === 'incomplete',
      supports_origin_reminders: endpoint === 'reminders',
    };
    const { handlers } = harness({ config: { ...config, manifest } });
    for (const other of ENDPOINTS) expect((await send(handlers, other)).status, other).toBe(other === endpoint ? 200 : 404);
  });

  it('stops reading a body at the limit', async () => {
    const { handlers, calls } = harness();
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(4096).fill(0x20));
      },
    });
    const response = await send(handlers, endpoint, { body: endless });
    expect(response.status).toBe(413);
    expect(await errorCode(response)).toBe('payload_too_large');
    expect(pulled).toBeLessThan(10);
    expect(calls).toEqual([]);
  });

  it('accepts a body of exactly the limit and refuses one more byte', async () => {
    const { handlers } = harness();
    const body = JSON.stringify(VALID_BODY[endpoint]);
    expect((await send(handlers, endpoint, { body: body.padEnd(16_384) })).status).toBe(200);
    expect((await send(handlers, endpoint, { body: body.padEnd(16_385) })).status).toBe(413);
  });

  it('does not blame the origin when the caller hangs up', async () => {
    const { handlers, calls, warnings } = harness();
    const broken = new ReadableStream<Uint8Array<ArrayBuffer>>({ pull: (controller) => controller.error(new Error('aborted')) });
    expect((await send(handlers, endpoint, { body: broken })).status).toBe(400);
    expect(calls).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('hides a failure of the origin, and never logs it', async () => {
    const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
    const fail = () => Promise.reject(new Error(`duplicate row for ${person.email}`));
    const { handlers, warnings } = harness({ listIncomplete: fail, sendReminders: fail });
    const response = await send(handlers, endpoint);
    const text = await response.clone().text();
    expect(response.status).toBe(500);
    expect(await errorCode(response)).toBe('internal_error');
    expect(text).not.toContain(person.email);
    expect(warnings).toEqual(['origin_failure']);
    for (const spy of consoles) expect(spy).not.toHaveBeenCalled();
  });
});
