import { createHmac, randomBytes } from 'node:crypto';
import { createApiKey, type CreatedApiKey, mintApiKeyToken } from '@waggle/auth';
import { DISABLED_MANIFEST, webhookGenericConnector } from '@waggle/connector-sdk';
import { SENDGRID_CONNECTOR_TYPE } from '@waggle/connectors-sendgrid';
import { INGEST_MAX_BODY_BYTES } from '@waggle/contracts/constants';
import {
  ALL_CAPABILITIES, bind, createIngestHarness, type GoldenTenant, type IngestHarness, loadTenant, mintRef, NOON, randomKeyring, stage, type TestEvent,
} from '@waggle/ingest/testing/harness';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { v7 as uuidv7 } from 'uuid';
import { createIngestEventsHandler } from './handler';

const demo = loadTenant('org_hive_demo');
const other = loadTenant('org_non_hive');
const goalStage = demo.text('program_stage', 'key', 2);
const NOW = new Date('2026-10-02T00:00:00.000Z');
const ring = randomKeyring(7);
let h: IngestHarness;
let demoKey: CreatedApiKey;
let otherKey: CreatedApiKey;
let post: (request: Request) => Promise<Response>;

const mint = (tenant: GoldenTenant, over: Partial<Parameters<typeof createApiKey>[2]> = {}) =>
  createApiKey(h.db, ring, { orgId: tenant.orgId, actorUserId: tenant.userId, scope: 'ingest', programId: tenant.programId, connectorId: tenant.connectionId, expiresAt: null, ...over });

beforeAll(async () => {
  h = await createIngestHarness(inject('templateDatabase'), [demo, other]);
  await h.setManifest(demo, ALL_CAPABILITIES);
  demoKey = await mint(demo);
  otherKey = await mint(other);
  post = createIngestEventsHandler(() => ({ db: h.db, env: { ...h.env, INGEST_HMAC_KEYS_JSON: ring }, now: () => NOW }));
});
afterAll(() => h.close());
afterEach(async () => {
  vi.restoreAllMocks();
  for (const { orgId } of [demo, other]) for (const table of ['event', 'event_dedupe', 'rollup_daily', 'touch', 'conversion', 'subject']) await h.sql(orgId, `delete from ${table}`);
});

const batch = (tenant: GoldenTenant, events: readonly TestEvent[], over: Record<string, unknown> = {}) => ({
  schema_version: 1, program_key: tenant.programKey, batch_id: uuidv7(), sent_at: NOW.toISOString(),
  events: events.map((event) => ({ event_id: uuidv7(), occurred_at: NOON, provenance: 'origin_measured', ...event })), ...over,
});

interface SignOptions { timestamp?: string; signature?: string | null; headers?: Record<string, string>; signedBody?: string }
/** Signs exactly as V3 §4.1 describes, independently of the server's own code. */
function signed(key: Pick<CreatedApiKey, 'token' | 'signingSecret'>, body: unknown, options: SignOptions = {}): Request {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const timestamp = options.timestamp ?? String(NOW.getTime() / 1000);
  const signature = options.signature === undefined
    ? `v1=${createHmac('sha256', key.signingSecret).update(`${timestamp}.${options.signedBody ?? text}`).digest('hex')}`
    : options.signature;
  const headers: Record<string, string> = { authorization: `Bearer ${key.token}`, 'x-timestamp': timestamp, 'content-type': 'application/json', ...options.headers };
  if (signature !== null) headers['x-signature'] = signature;
  return new Request('https://app.example.invalid/v1/ingest/events', { method: 'POST', headers, body: text });
}
async function outcome(request: Request): Promise<[number, string]> {
  const response = await post(request);
  const body = (await response.json()) as { error?: { code: string } };
  return [response.status, body.error?.code ?? 'none'];
}
async function expectNothingStored(tenant = demo): Promise<void> {
  for (const table of ['event', 'event_dedupe', 'conversion', 'subject', 'touch']) expect(await h.sql(tenant.orgId, `select 1 from ${table}`), table).toEqual([]);
}

describe('POST /v1/ingest/events', () => {
  it('stores a signed batch and reports it event by event', async () => {
    const response = await post(signed(demoKey, batch(demo, [{ ...bind(1, mintRef(h.env, demo)), event_id: 'e1' }, { ...stage(1, goalStage), event_id: 'e2' }])));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ received_at: NOW.toISOString(), summary: { accepted: 2, duplicate: 0, rejected: 0 }, results: [{ event_id: 'e1', reason_code: 'ok' }, { event_id: 'e2', reason_code: 'ok' }] });
    expect(await h.sql(demo.orgId, 'select connector_id, program_id from event')).toEqual(Array.from({ length: 2 }, () => ({ connector_id: demo.connectionId, program_id: demo.programId })));
  });

  it('accepts a generic webhook tenant with its own narrow manifest', async () => {
    expect(other.manifest).toEqual(webhookGenericConnector.manifest);
    const purchase = stage(1, other.text('program_stage', 'key', 1), 'entered', { instance_key: 'order-1', inline_ref: { ref: mintRef(h.env, other) } });
    const response = await post(signed(otherKey, batch(other, [purchase, stage(1, other.text('program_stage', 'key', 1))])));
    expect(response.status).toBe(207);
    expect(await response.json()).toMatchObject({ results: [{ reason_code: 'ok' }, { reason_code: 'missing_instance_key' }] });
  });

  it('answers 200, 207 and 422 depending on how much was rejected', async () => {
    const good = { ...stage(1, goalStage), event_id: 'same' };
    const bad = stage(1, 'nope');
    expect(await outcome(signed(demoKey, batch(demo, [good, good])))).toEqual([200, 'none']);
    expect(await outcome(signed(demoKey, batch(demo, [good, bad])))).toEqual([207, 'none']);
    expect(await outcome(signed(demoKey, batch(demo, [bad, bad])))).toEqual([422, 'none']);
  });

  it('answers 401 without storing a byte unless token, time and signature are all right', async () => {
    const body = batch(demo, [stage(1, goalStage)]);
    const at = NOW.getTime() / 1000;
    const { signingSecret } = demoKey;
    const cases: Request[] = [
      signed(demoKey, body, { headers: { authorization: '' } }),
      signed(demoKey, body, { headers: { authorization: `Basic ${demoKey.token}` } }),
      signed({ ...demoKey, token: mintApiKeyToken('ingest').token }, body),
      signed({ ...demoKey, token: `${demoKey.token.slice(0, -1)}${demoKey.token.endsWith('0') ? '1' : '0'}` }, body),
      signed({ ...demoKey, signingSecret: randomBytes(32) }, body),
      signed({ ...demoKey, signingSecret: otherKey.signingSecret }, body),
      signed(demoKey, body, { signature: null }),
      signed(demoKey, body, { signature: 'v1=00' }),
      signed(demoKey, body, { signature: `v2=${'0'.repeat(64)}` }),
      signed(demoKey, body, { signedBody: JSON.stringify({ ...body, program_key: 'x' }) }),
      signed(demoKey, body, { timestamp: String(at - 301) }),
      signed(demoKey, body, { timestamp: String(at + 301) }),
      signed(demoKey, body, { timestamp: 'now' }),
      // The timestamp is part of what is signed, so it cannot be refreshed.
      signed(demoKey, body, { signature: `v1=${createHmac('sha256', signingSecret).update(`${at - 100}.${JSON.stringify(body)}`).digest('hex')}` }),
    ];
    for (const [i, request] of cases.entries()) expect(await outcome(request), `case ${i}`).toEqual([401, 'unauthorized']);
    await expectNothingStored();
    expect(await outcome(signed(demoKey, body, { timestamp: String(at - 300) }))).toEqual([200, 'none']);
  });

  it('refuses expired, revoked, wrongly scoped and connectionless keys', async () => {
    const body = batch(demo, [stage(1, goalStage)]);
    expect(await outcome(signed(await mint(demo, { expiresAt: new Date(NOW.getTime() - 1) }), body))).toEqual([401, 'unauthorized']);
    const revoked = await mint(demo);
    await h.sql(demo.orgId, 'update api_key set revoked_at = now() - interval \'1 year\' where id = $1', [revoked.key.id]);
    expect(await outcome(signed(revoked, body))).toEqual([401, 'unauthorized']);
    for (const scope of ['query', 'mcp', 'registry'] as const) expect(await outcome(signed(await mint(demo, { scope }), body))).toEqual([403, 'forbidden_scope']);
    const unsealed = await mint(demo);
    await h.sql(demo.orgId, 'update api_key set signing_secret_enc = null where id = $1', [unsealed.key.id]);
    expect(await outcome(signed(unsealed, body))).toEqual([401, 'unauthorized']);
    await expectNothingStored();
  });

  it('never lets a key of one tenant or program reach another', async () => {
    const sibling = demo.text('program', 'slug', 1);
    expect(await outcome(signed(demoKey, batch(demo, [stage(1, goalStage)], { program_key: sibling })))).toEqual([403, 'forbidden_scope']);
    expect(await outcome(signed(demoKey, batch(other, [stage(1, goalStage)])))).toEqual([422, 'unknown_program_key']);
    expect(await outcome(signed(demoKey, batch(demo, [stage(1, goalStage)], { program_key: 'does-not-exist' })))).toEqual([422, 'unknown_program_key']);
    await expectNothingStored();
    await expectNothingStored(other);
  });

  // The conversion manifest comes first, the key second and the change last: keys are not minted for such connections.
  it.each([
    ['a disabled manifest', { capability_manifest_json: DISABLED_MANIFEST }],
    ['a malformed manifest', { capability_manifest_json: { supports_multi_touch: true } }],
    ['a delivery webhook connection', { capability_manifest_json: DISABLED_MANIFEST, connector_type: SENDGRID_CONNECTOR_TYPE }],
  ])('refuses a key whose connection has turned into %s', async (_name, change) => {
    const [before] = await h.sql(demo.orgId, 'select connector_type, capability_manifest_json from connection where id = $1', [demo.connectionId]);
    const key = await mint(demo);
    const next = { ...before, ...change };
    const write = (row: Record<string, unknown>) =>
      h.sql(demo.orgId, 'update connection set connector_type = $2, capability_manifest_json = $3 where id = $1', [demo.connectionId, row.connector_type, row.capability_manifest_json]);
    await write(next);
    try {
      expect(await outcome(signed(key, batch(demo, [stage(1, goalStage), bind(1, mintRef(h.env, demo))])))).toEqual([403, 'forbidden_scope']);
      await expectNothingStored();
    } finally {
      await write(before!);
    }
  });

  it('tells malformed batches from batches of the wrong size', async () => {
    const events = Array.from({ length: 501 }, () => ({ event_id: 'x' }));
    expect(await outcome(signed(demoKey, '{"events": ['))).toEqual([400, 'invalid_schema']);
    expect(await outcome(signed(demoKey, 'null'))).toEqual([400, 'invalid_schema']);
    expect(await outcome(signed(demoKey, batch(demo, [stage(1, goalStage)], { schema_version: 2 })))).toEqual([400, 'invalid_schema']);
    expect(await outcome(signed(demoKey, batch(demo, [stage(1, goalStage)], { extra: true })))).toEqual([400, 'invalid_schema']);
    expect(await outcome(signed(demoKey, batch(demo, [])))).toEqual([422, 'invalid_schema']);
    expect(await outcome(signed(demoKey, batch(demo, [], { events })))).toEqual([422, 'batch_too_large']);
    await expectNothingStored();
  });

  it('stops reading after 2 MiB, whether or not the length was announced', async () => {
    const announced = signed(demoKey, 'x'.repeat(INGEST_MAX_BODY_BYTES + 1));
    expect(await outcome(announced)).toEqual([413, 'payload_too_large']);
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 65_536;
        controller.enqueue(new Uint8Array(65_536));
      },
    });
    const { headers } = signed(demoKey, '');
    const request = new Request('https://app.example.invalid/v1/ingest/events', { method: 'POST', headers, body: endless, duplex: 'half' } as RequestInit);
    expect(await outcome(request)).toEqual([413, 'payload_too_large']);
    expect(sent).toBeLessThan(INGEST_MAX_BODY_BYTES + 4 * 65_536);
    // An unknown caller is turned away before its body is read at all.
    expect(await outcome(signed({ ...demoKey, token: mintApiKeyToken('ingest').token }, 'x'.repeat(INGEST_MAX_BODY_BYTES + 1)))).toEqual([401, 'unauthorized']);
  });

  it('hides an unexpected failure behind a generic answer', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = createIngestEventsHandler(() => {
      throw new Error(`cannot reach ${demo.programKey}`);
    });
    const response = await broken(signed(demoKey, batch(demo, [stage(1, goalStage)])));
    expect(response.status).toBe(500);
    expect(await response.text() + error.mock.calls.join()).not.toContain(demo.programKey);
  });
});
