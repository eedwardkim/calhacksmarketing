import { createHmac, createPublicKey, generateKeyPairSync, type KeyObject, randomBytes, randomUUID, sign, verify } from 'node:crypto';
import { DISABLED_MANIFEST } from '@waggle/connector-sdk';
import { SENDGRID_CONNECTOR_TYPE, SENDGRID_SIGNATURE_HEADER, SENDGRID_TIMESTAMP_HEADER } from '@waggle/connectors-sendgrid';
import { CLOCK_SKEW_MAX_S, SENDGRID_MAX_BODY_BYTES, SENDGRID_REPLAY_S } from '@waggle/contracts/constants';
import { createAppWebPool, createDb, type Database } from '@waggle/db';
import { createScratchDatabase, type ScratchDatabase } from '@waggle/db/testing/scratch';
import { inTenant, type SeededTenant, seedTenant } from '@waggle/db/testing/seed';
import type { Kysely } from 'kysely';
import pg from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createSendgridWebhookHandler } from './handler';

// Ten minutes into a new month and a new UTC day, so events from the evening before cross both boundaries.
const NOW = new Date('2026-07-01T00:10:00.000Z');
const LAST_EVENING = Date.parse('2026-06-30T23:58:00.000Z') / 1000;
const THIS_MORNING = Date.parse('2026-07-01T00:05:00.000Z') / 1000;
const HMAC_KEY = randomBytes(32);

let scratch: ScratchDatabase;
let migrator: pg.Client;
let db: Kysely<Database>;
let a: SeededTenant;
let b: SeededTenant;

beforeAll(async () => {
  scratch = await createScratchDatabase(inject('templateDatabase'));
  migrator = new pg.Client({ connectionString: scratch.migratorUrl });
  await migrator.connect();
  a = await seedTenant(migrator, 'alpha', 'A1B2C3D');
  b = await seedTenant(migrator, 'beta', 'E4F5G6H');
  db = createDb(createAppWebPool({ connectionString: scratch.appWebUrl }));
});
afterAll(async () => {
  await db?.destroy();
  await migrator?.end();
  await scratch?.drop();
});
afterEach(() => vi.restoreAllMocks());

function keyPair(namedCurve = 'prime256v1') {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve });
  return { privateKey, pem: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
}
const { privateKey, pem } = keyPair();
const CONFIG = { sendgrid_public_key_pem: pem, allowed_categories: ['spring'] };

interface ConnectionOverrides { program_id?: string | null; connector_type?: string; status?: string; config?: object }

/** Each test gets its own connection, so their counters never mix. */
async function connect(tenant: SeededTenant, overrides: ConnectionOverrides = {}): Promise<string> {
  const { program_id = tenant.programId, connector_type = SENDGRID_CONNECTOR_TYPE, status = 'active', config = CONFIG } = overrides;
  const id = uuidv7();
  await inTenant(migrator, tenant.orgId, () => migrator.query(
    `insert into connection (org_id, id, program_id, connector_type, display_name, capability_manifest_json, config_json, status)
     values ($1, $2, $3, $4, 'Delivery', $5, $6, $7)`,
    [tenant.orgId, id, program_id, connector_type, DISABLED_MANIFEST, config, status]));
  return id;
}

interface DeliveryOptions { now?: Date; key?: KeyObject; signedAt?: number; headers?: Record<string, string | undefined>; sentBody?: Uint8Array }

async function deliver(connectionId: string, body: unknown, options: DeliveryOptions = {}) {
  const { now = NOW, key = privateKey, signedAt = Math.floor(now.getTime() / 1000), headers = {} } = options;
  const raw = body instanceof Uint8Array ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const signature = sign('sha256', Buffer.concat([Buffer.from(String(signedAt)), raw]), key).toString('base64');
  const all = { [SENDGRID_SIGNATURE_HEADER]: signature, [SENDGRID_TIMESTAMP_HEADER]: String(signedAt), ...headers };
  const request = new Request('https://app.example.invalid/api/webhooks/x', {
    method: 'POST',
    headers: Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined),
    body: new Uint8Array(options.sentBody ?? raw),
  });
  const POST = createSendgridWebhookHandler(() => ({ db, env: { MESSAGE_HASH_KEY_B64: HMAC_KEY.toString('base64') }, now: () => now }));
  const response = await POST(request, { params: Promise.resolve({ connectionId }) });
  return { status: response.status, headers: response.headers, body: await response.json() };
}

let sequence = 0;
function event(overrides: Record<string, unknown> = {}) {
  sequence += 1;
  return { event: 'delivered', category: ['spring'], timestamp: THIS_MORNING, sg_event_id: `event-${sequence}`, sg_message_id: `message-${sequence}.filter0001.1.2.0`, ...overrides };
}

type Row = Record<string, unknown>;
async function rowsOf(tenant: SeededTenant, connectionId: string) {
  return inTenant(migrator, tenant.orgId, async () => {
    const query = async (text: string, value = connectionId) => (await migrator.query<Row>(text, [value])).rows;
    return {
      messages: await query('select * from message_hash_log where connection_id = $1 order by occurred_at, sg_message_id_hash'),
      metrics: await query('select * from metric_snapshot where connection_id = $1 order by window_start, metric_key'),
      claims: await query(
        `select org_id, bucket_month::text, dedupe_key, subject_id_hash, expires_at from event_dedupe where source_namespace = $1 order by dedupe_key`,
        `sendgrid:${connectionId}`),
    };
  });
}
const countsOf = async (tenant: SeededTenant, connectionId: string) =>
  Object.fromEntries((await rowsOf(tenant, connectionId)).metrics.map((row) => [`${row.metric_key} ${(row.window_start as Date).toISOString().slice(0, 10)}`, Number(row.metric_value)]));
const NOTHING = { messages: [], metrics: [], claims: [] };

/** The text of every row the tenant has, by table. */
async function everyRow(tenant: SeededTenant): Promise<Map<string, string>> {
  return inTenant(migrator, tenant.orgId, async () => {
    const { rows: tables } = await migrator.query<{ name: string }>(
      `select quote_ident(c.relname) as name from pg_class c join pg_attribute t on t.attrelid = c.oid and t.attname = 'org_id'
       where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relispartition
         and has_table_privilege(c.oid, 'select') order by 1`);
    const dump = new Map<string, string>();
    for (const { name } of tables) {
      const { rows } = await migrator.query<{ row: string }>(`select to_jsonb(t)::text as row from ${name} t order by 1`);
      dump.set(name, rows.map(({ row }) => row).join('\n'));
    }
    return dump;
  });
}

const sgMessageHash = (tenant: SeededTenant, connectionId: string, messageId: string) =>
  createHmac('sha256', HMAC_KEY).update(['waggle.sgmsg.v1', tenant.orgId, connectionId, messageId].join('\0')).digest('hex');

describe('a verified delivery', () => {
  it('becomes daily counters, one row per message and one claim per event', async () => {
    const id = await connect(a);
    const events = [
      event({ sg_message_id: 'shared.filter0001.1.2.0', timestamp: LAST_EVENING }),
      event({ sg_message_id: 'shared.filterdrecv-9.0', timestamp: LAST_EVENING + 1, event: 'bounce', category: 'spring' }),
      event({ sg_message_id: 'other.filter0001.1.2.0' }),
      event({ sg_message_id: undefined }),
    ];
    const response = await deliver(id, events);
    expect([response.status, response.body]).toEqual([200, { accepted: 4, duplicate: 0, dropped: 0 }]);
    expect(response.headers.get('cache-control')).toBe('no-store');

    const { messages, metrics, claims } = await rowsOf(a, id);
    const message = { org_id: a.orgId, connection_id: id, program_id: a.programId, hmac_key_version: 1 };
    expect(messages).toMatchObject([
      { ...message, sg_message_id_hash: sgMessageHash(a, id, 'shared'), last_event_type: 'bounce', occurred_at: new Date((LAST_EVENING + 1) * 1000) },
      { ...message, sg_message_id_hash: sgMessageHash(a, id, 'other'), last_event_type: 'delivered', occurred_at: new Date(THIS_MORNING * 1000) },
    ]);
    for (const row of messages) expect((row.delete_by as Date).getTime() - (row.occurred_at as Date).getTime()).toBe(720 * 3_600_000);

    const metric = { org_id: a.orgId, external_object_id: null, observed_at: NOW, provenance: 'platform_reported', delete_by: null };
    const june30 = { window_start: new Date('2026-06-30T00:00:00Z'), window_end: new Date('2026-07-01T00:00:00Z'), provisional: false };
    const july1 = { window_start: new Date('2026-07-01T00:00:00Z'), window_end: new Date('2026-07-02T00:00:00Z'), provisional: true };
    expect(metrics).toMatchObject([
      { ...metric, ...june30, metric_key: 'bounce', metric_value: '1' },
      { ...metric, ...june30, metric_key: 'delivered', metric_value: '1' },
      { ...metric, ...july1, metric_key: 'delivered', metric_value: '2' },
    ]);
    expect(metrics).toHaveLength(3);

    const claim = { org_id: a.orgId, subject_id_hash: null };
    expect(claims).toEqual(events.map(({ sg_event_id, timestamp }) => {
      const expiry = timestamp === THIS_MORNING ? '2027-08-01T00:05:00.000Z' : new Date(Date.parse('2027-07-30T23:58:00.000Z') + (timestamp - LAST_EVENING) * 1000).toISOString();
      return { ...claim, bucket_month: timestamp === THIS_MORNING ? '2026-07-01' : '2026-06-01', dedupe_key: sg_event_id, expires_at: new Date(expiry) };
    }).sort((x, y) => (x.dedupe_key < y.dedupe_key ? -1 : 1)));
  });

  it('writes to three tables and stores nothing personal, not even in a log line', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
    const id = await connect(a);
    const before = await everyRow(a);
    const secret = randomUUID().slice(0, 8);
    const personal = {
      email: `reader-${secret}@example.invalid`, ip: '198.51.100.77', useragent: `SyntheticAgent/${secret}`, url: `https://origin.example.invalid/p?token=${secret}`,
      reason: `550 5.1.1 <reader-${secret}@example.invalid> unknown`, 'smtp-id': `<smtp-${secret}@example.invalid>`, custom_arg: secret,
    };
    const rawMessageId = `raw-${secret}`;
    const types = ['delivered', 'bounce', 'dropped', 'spamreport', 'unsubscribe', 'group_unsubscribe', 'group_resubscribe', 'open', 'click', 'processed', 'deferred'];
    const response = await deliver(id, types.map((type) => event({ ...personal, event: type, sg_message_id: `${rawMessageId}.filter0001.1.2.0` })));
    expect(response.body).toEqual({ accepted: 7, duplicate: 0, dropped: 4 });

    const after = await everyRow(a);
    const changed = [...after].filter(([table, rows]) => rows !== before.get(table)).map(([table]) => table);
    expect(changed).toEqual(['event_dedupe', 'message_hash_log', 'metric_snapshot']);
    const everything = JSON.stringify([[...after.values()], response.body, logs.map((log) => log.mock.calls)]);
    for (const value of [secret, personal.ip, 'SyntheticAgent', '550 5.1.1', rawMessageId]) expect(everything).not.toContain(value);
    expect(everything).toContain(sgMessageHash(a, id, rawMessageId));
  });

  it('drops tracked and per-recipient events', async () => {
    const id = await connect(a);
    const body = ['open', 'click', 'processed', 'deferred', 'something_new'].map((type) => event({ event: type }));
    expect((await deliver(id, body)).body).toEqual({ accepted: 0, duplicate: 0, dropped: 5 });
    expect(await rowsOf(a, id)).toEqual(NOTHING);
  });

  it('drops events outside the category allow list, and all of them when the list is empty', async () => {
    const [id, closed] = [await connect(a), await connect(a, { config: { ...CONFIG, allowed_categories: [] } })];
    const body = [undefined, '', [], ['other'], 'Spring'].map((category) => event({ category }));
    expect((await deliver(id, [...body, event({ category: ['other', 'spring'] })])).body).toEqual({ accepted: 1, duplicate: 0, dropped: 5 });
    expect((await deliver(closed, [...body, event()])).body).toEqual({ accepted: 0, duplicate: 0, dropped: 6 });
    expect(await rowsOf(a, closed)).toEqual(NOTHING);
  });

  it('accepts a full 1 MiB of events', async () => {
    const id = await connect(a);
    const events = Array.from({ length: 10_000 }, (_, i) => ({ event: 'delivered', category: 'spring', timestamp: THIS_MORNING, sg_event_id: `n${i}` }));
    const text = JSON.stringify(events).padEnd(SENDGRID_MAX_BODY_BYTES, ' ');
    expect(Buffer.byteLength(text)).toBe(SENDGRID_MAX_BODY_BYTES);
    expect((await deliver(id, text)).body).toEqual({ accepted: 10_000, duplicate: 0, dropped: 0 });
    expect(await countsOf(a, id)).toEqual({ 'delivered 2026-07-01': 10_000 });
  });
});

describe('repeats (GF-20)', () => {
  it('counts a replayed body once, also when it returns after midnight of a new month', async () => {
    const id = await connect(a);
    const body = [event({ timestamp: LAST_EVENING }), event({ timestamp: LAST_EVENING, event: 'bounce' })];
    const lateEvening = new Date((LAST_EVENING + 30) * 1000);
    expect((await deliver(id, body, { now: lateEvening })).body).toEqual({ accepted: 2, duplicate: 0, dropped: 0 });
    const { messages, claims } = await rowsOf(a, id);
    // Once with the original signature, once signed again.
    for (const signedAt of [LAST_EVENING + 30, undefined]) {
      expect((await deliver(id, body, { signedAt })).body).toEqual({ accepted: 0, duplicate: 2, dropped: 0 });
    }
    expect(await countsOf(a, id)).toEqual({ 'bounce 2026-06-30': 1, 'delivered 2026-06-30': 1 });
    expect(await rowsOf(a, id)).toMatchObject({ messages, claims });
  });

  it('counts an event id once within one body', async () => {
    const id = await connect(a);
    const once = event();
    expect((await deliver(id, [once, event(), once])).body).toEqual({ accepted: 2, duplicate: 1, dropped: 0 });
    expect(await countsOf(a, id)).toEqual({ 'delivered 2026-07-01': 2 });
  });

  it('treats both spellings of the connection id as one connection', async () => {
    const id = await connect(a);
    const body = [event({ sg_message_id: 'spelled' })];
    expect((await deliver(id.toUpperCase(), body)).body).toEqual({ accepted: 1, duplicate: 0, dropped: 0 });
    expect((await deliver(id, body)).body).toEqual({ accepted: 0, duplicate: 1, dropped: 0 });
    expect((await rowsOf(a, id)).messages.map((row) => row.sg_message_id_hash)).toEqual([sgMessageHash(a, id, 'spelled')]);
  });

  it('adds later events to the same day and closes the day once it is over', async () => {
    const id = await connect(a);
    await deliver(id, [event()]);
    await deliver(id, [event({ timestamp: THIS_MORNING + 60 }), event()]);
    expect((await rowsOf(a, id)).metrics).toMatchObject([{ metric_value: '3', provisional: true, observed_at: NOW }]);
    const tomorrow = new Date('2026-07-02T00:00:00.000Z');
    await deliver(id, [event()], { now: tomorrow });
    const { metrics } = await rowsOf(a, id);
    expect(metrics).toMatchObject([{ metric_value: '4', provisional: false, observed_at: tomorrow }]);
    expect(metrics).toHaveLength(1);
  });

  it('keeps the latest event of a message, whatever the order of arrival', async () => {
    const id = await connect(a);
    const at = (seconds: number, type: string) => event({ sg_message_id: 'm.filter1', timestamp: THIS_MORNING + seconds, event: type });
    const state = async () => (await rowsOf(a, id)).messages.map((row) => [row.last_event_type, row.occurred_at]);
    await deliver(id, [at(20, 'bounce'), at(10, 'delivered')]);
    expect(await state()).toEqual([['bounce', new Date((THIS_MORNING + 20) * 1000)]]);
    await deliver(id, [at(15, 'dropped')]);
    expect(await state()).toEqual([['bounce', new Date((THIS_MORNING + 20) * 1000)]]);
    await deliver(id, [at(30, 'spamreport')]);
    expect(await state()).toEqual([['spamreport', new Date((THIS_MORNING + 30) * 1000)]]);
    const [row] = (await rowsOf(a, id)).messages;
    expect(row?.delete_by).toEqual(new Date((THIS_MORNING + 30 + 30 * 86_400) * 1000));
  });

  it('keeps one row per message and per day when different events arrive in parallel', async () => {
    const id = await connect(a);
    // No common event id: a shared one would serialize the transactions through its dedupe row.
    const bodies = Array.from({ length: 12 }, () => [event({ sg_message_id: 'parallel' })]);
    const responses = await Promise.all(bodies.map((body) => deliver(id, body)));
    expect(responses.map(({ body }) => body)).toEqual(bodies.map(() => ({ accepted: 1, duplicate: 0, dropped: 0 })));
    const { messages, metrics } = await rowsOf(a, id);
    expect(messages).toHaveLength(1);
    expect(metrics.map((row) => row.metric_value)).toEqual(['12']);
  });

  it('makes deliveries of one connection wait for each other, and no others', async () => {
    const [id, other] = [await connect(a), await connect(a)];
    await migrator.query('begin');
    await migrator.query(`select pg_advisory_xact_lock(hashtextextended('sendgrid:' || $1, 0))`, [id]);
    const waiting = deliver(id, [event()]);
    try {
      expect((await deliver(other, [event()])).status).toBe(200);
      await vi.waitFor(async () => {
        const { rows } = await migrator.query(`select 1 from pg_locks where locktype = 'advisory' and not granted
          and database = (select oid from pg_database where datname = current_database())`);
        expect(rows).toHaveLength(1);
      }, 5_000);
    } finally {
      await migrator.query('commit');
    }
    expect((await waiting).body).toEqual({ accepted: 1, duplicate: 0, dropped: 0 });
  });

  it('counts a body once when copies of it arrive in parallel', async () => {
    const id = await connect(a);
    const body = [event(), event()];
    const responses = await Promise.all(Array.from({ length: 6 }, () => deliver(id, body)));
    expect(responses.map((response) => response.body.accepted).sort()).toEqual([0, 0, 0, 0, 0, 2]);
    expect(await countsOf(a, id)).toEqual({ 'delivered 2026-07-01': 2 });
  });
});

describe('refusals (GF-20)', () => {
  const refusal = (response: { status: number; body: { error: { code: string } } }) => `${response.status} ${response.body.error.code}`;

  it.each(['secp384r1', 'secp256k1'])('refuses a genuine %s signature even if such a key was stored', async (curve) => {
    const other = keyPair(curve);
    const id = await connect(a, { config: { ...CONFIG, sendgrid_public_key_pem: other.pem } });
    const probe = Buffer.from('probe');
    expect(verify('sha256', probe, createPublicKey(other.pem), sign('sha256', probe, other.privateKey))).toBe(true);
    expect(refusal(await deliver(id, [event()], { key: other.privateKey }))).toBe('401 invalid_signature');
    expect(await rowsOf(a, id)).toEqual(NOTHING);
  });

  it('answers every authentication failure alike and writes nothing', async () => {
    const id = await connect(a);
    const body = [event()];
    const nowSeconds = NOW.getTime() / 1000;
    const failures = [
      await deliver(id, body, { key: keyPair().privateKey }),
      await deliver(id, body, { sentBody: Buffer.from(`${JSON.stringify(body)} `) }),
      await deliver(id, body, { headers: { [SENDGRID_TIMESTAMP_HEADER]: String(nowSeconds + 1) } }),
      await deliver(id, body, { headers: { [SENDGRID_TIMESTAMP_HEADER]: undefined } }),
      await deliver(id, body, { headers: { [SENDGRID_SIGNATURE_HEADER]: undefined } }),
      await deliver(id, body, { headers: { [SENDGRID_SIGNATURE_HEADER]: 'not base64' } }),
      await deliver(id, body, { signedAt: nowSeconds - SENDGRID_REPLAY_S - 1 }),
      await deliver(id, body, { signedAt: nowSeconds + CLOCK_SKEW_MAX_S + 1 }),
      // The signature is checked first, so a forged body learns nothing about its syntax.
      await deliver(id, 'not json', { key: keyPair().privateKey }),
    ];
    for (const config of [{}, { allowed_categories: ['spring'] }, { sendgrid_public_key_pem: pem }, { ...CONFIG, allowed_categories: 'spring' }]) {
      failures.push(await deliver(await connect(a, { config }), body));
    }
    for (const failure of failures) {
      expect(failure.status).toBe(401);
      expect(failure.body).toEqual(failures[0]?.body);
    }
    expect(await rowsOf(a, id)).toEqual(NOTHING);
  });

  it('accepts both edges of the replay window', async () => {
    const id = await connect(a);
    for (const offset of [-SENDGRID_REPLAY_S, CLOCK_SKEW_MAX_S]) {
      expect((await deliver(id, [event()], { signedAt: NOW.getTime() / 1000 + offset })).status).toBe(200);
    }
  });

  it('refuses more than 1 MiB before it looks at anything else', async () => {
    const id = await connect(a);
    const tooLarge = JSON.stringify([event()]).padEnd(SENDGRID_MAX_BODY_BYTES + 1, ' ');
    expect(refusal(await deliver(id, tooLarge))).toBe('413 payload_too_large');
    expect(refusal(await deliver(id, tooLarge, { headers: { [SENDGRID_SIGNATURE_HEADER]: undefined } }))).toBe('413 payload_too_large');
    expect(await rowsOf(a, id)).toEqual(NOTHING);
  });

  it('refuses a connection without a program, but only after the signature', async () => {
    const id = await connect(a, { program_id: null });
    expect(refusal(await deliver(id, [event()]))).toBe('422 program_required');
    expect(refusal(await deliver(id, [event()], { key: keyPair().privateKey }))).toBe('401 invalid_signature');
    expect(await rowsOf(a, id)).toEqual(NOTHING);
  });

  it('answers alike for every connection that does not take deliveries', async () => {
    const suspended = await seedTenant(migrator, 'gamma', 'J7K8M9N');
    const ofSuspended = await connect(suspended);
    await inTenant(migrator, suspended.orgId, () => migrator.query(`update organization set status = 'suspended' where id = $1`, [suspended.orgId]));
    const ids = [
      'not-a-uuid', randomUUID(), a.connectionId, await connect(a, { connector_type: 'webhook-generic' }), ofSuspended,
      await connect(a, { status: 'disabled' }), await connect(a, { status: 'pending' }), await connect(a, { status: 'error' }),
    ];
    const answers = [];
    for (const id of ids) answers.push(await deliver(id, [event()]));
    for (const answer of answers) {
      expect(answer.status).toBe(404);
      expect(answer.body).toEqual(answers[0]?.body);
    }
    for (const id of ids.slice(2)) expect(await rowsOf(a, id)).toEqual(NOTHING);
    expect(await rowsOf(suspended, ofSuspended)).toEqual(NOTHING);
  });

  it('refuses a signed body that is not a JSON array and does not quote it', async () => {
    const id = await connect(a);
    const invalidUtf8 = Buffer.concat([Buffer.from('["'), Buffer.from([0xff, 0xfe]), Buffer.from('"]')]);
    for (const body of ['', '[{"email":"reader@example.invalid"', invalidUtf8]) expect(refusal(await deliver(id, body))).toBe('400 invalid_json');
    for (const body of ['{"email":"reader@example.invalid"}', 'null', '"reader@example.invalid"']) {
      const response = await deliver(id, body);
      expect(refusal(response)).toBe('400 invalid_body');
      expect(JSON.stringify(response.body)).not.toContain('reader');
    }
    expect((await deliver(id, [])).body).toEqual({ accepted: 0, duplicate: 0, dropped: 0 });
    expect(await rowsOf(a, id)).toEqual(NOTHING);
  });
});

describe('two tenants', () => {
  it('do not share events, messages or counters', async () => {
    const other = keyPair();
    const [ofA, ofB] = [await connect(a), await connect(b, { config: { ...CONFIG, sendgrid_public_key_pem: other.pem } })];
    const body = [event({ sg_message_id: 'same' })];
    expect((await deliver(ofA, body)).body.accepted).toBe(1);
    expect((await deliver(ofB, body)).status).toBe(401); // signed with the key of the first tenant
    expect(await rowsOf(b, ofB)).toEqual(NOTHING);

    expect((await deliver(ofB, body, { key: other.privateKey })).body.accepted).toBe(1);
    const [rowsA, rowsB] = [await rowsOf(a, ofA), await rowsOf(b, ofB)];
    expect(rowsA.messages.map((row) => row.sg_message_id_hash)).toEqual([sgMessageHash(a, ofA, 'same')]);
    expect(rowsB.messages.map((row) => row.sg_message_id_hash)).toEqual([sgMessageHash(b, ofB, 'same')]);
    expect(rowsB.messages[0]?.sg_message_id_hash).not.toBe(rowsA.messages[0]?.sg_message_id_hash);
    // Row-level security hides the other tenant's rows even by exact connection id.
    expect(await rowsOf(a, ofB)).toEqual(NOTHING);
    expect(await rowsOf(b, ofA)).toEqual(NOTHING);
  });
});
