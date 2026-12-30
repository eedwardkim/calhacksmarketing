import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { ConnectorCapabilityManifest } from '@waggle/contracts/manifest';
import type { HmacKeyring } from '@waggle/contracts/env';
import type { ReasonCode } from '@waggle/contracts/enums';
import type { IngestBatchResponse } from '@waggle/contracts/ingest';
import { encodeSignedRef, generateClickId } from '@waggle/contracts/ref-codec';
import { createAppWebPool, createDb, type Database } from '@waggle/db';
// Declares the type of inject('templateDatabase') for every test that uses this harness.
import type {} from '@waggle/db/testing/global-setup';
import { createScratchDatabase } from '@waggle/db/testing/scratch';
import type { Kysely } from 'kysely';
import pg from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { ingestEventBatch } from '../batch';
import type { IngestEnv } from '../scope';

// Integration test support. No runtime module imports it.

const GOLDEN = new URL('../../../../infra/fixtures/golden/', import.meta.url);

export function golden<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(`${name}.json`, GOLDEN), 'utf8')) as T;
}

type Row = Record<string, unknown>;
interface TenantFixture {
  org_id: string;
  tables: { table: string; rows: Row[] }[];
}

export const VECTORS = golden<{
  org_id: string; ref7: string; kid: number; ts_unix: number; click_id: string; test_edge_key_hex: string; test_origin_key_hex: string;
  vectors: { name: string; signed_ref: string }[];
}>('ref-vectors');

export function vector(name: 'V1_EDGE' | 'V2_NURTURE' | 'V3_ORIGIN'): string {
  const found = VECTORS.vectors.find((entry) => entry.name === name);
  if (!found) throw new Error(`no golden vector ${name}`);
  return found.signed_ref;
}

/** Typed access to one golden tenant. Tests read names from the JSON instead of repeating them. */
export function loadTenant(name: 'org_hive_demo' | 'org_non_hive' | 'org_collision_b') {
  const fixture = golden<TenantFixture>(name);
  const rows = (table: string): Row[] => fixture.tables.find((entry) => entry.table === table)?.rows ?? [];
  const text = (table: string, column: string, index = 0): string => {
    const value = rows(table)[index]?.[column];
    if (typeof value !== 'string') throw new Error(`fixture ${name} has no ${table}.${column}`);
    return value;
  };
  return {
    orgId: fixture.org_id,
    programId: text('program', 'id'),
    programKey: text('program', 'slug'),
    connectionId: text('connection', 'id'),
    placementId: text('placement_ref', 'id'),
    refCode: text('placement_ref', 'ref_code'),
    bucketId: text('placement_ref', 'source_bucket_id'),
    destinationId: text('destination', 'id'),
    userId: text('auth.user', 'id'),
    linkVersionId: text('link_version', 'id'),
    manifest: rows('connection')[0]?.capability_manifest_json as ConnectorCapabilityManifest,
    fixture,
    rows,
    text,
  };
}
export type GoldenTenant = ReturnType<typeof loadTenant>;

const hexKeyring = (hex: string): HmacKeyring => ({
  active_kid: VECTORS.kid,
  keys: { [String(VECTORS.kid)]: { key_b64: Buffer.from(hex, 'hex').toString('base64'), valid_from: '2026-01-01T00:00:00Z', verify_until: null } },
});

export function randomKeyring(kid = 1): HmacKeyring {
  return { active_kid: kid, keys: { [String(kid)]: { key_b64: randomBytes(32).toString('base64'), valid_from: '2026-01-01T00:00:00Z', verify_until: null } } };
}

/** The golden vectors verify under these keys. Every other tenant gets keys of its own. */
export function testEnv(otherOrgIds: readonly string[] = []): IngestEnv {
  const others = () => Object.fromEntries(otherOrgIds.map((orgId) => [orgId, randomKeyring()]));
  return {
    CLICK_REF_EDGE_KEYS_JSON: { ...others(), [VECTORS.org_id]: hexKeyring(VECTORS.test_edge_key_hex) },
    CLICK_REF_ORIGIN_KEYS_JSON: { ...others(), [VECTORS.org_id]: hexKeyring(VECTORS.test_origin_key_hex) },
    ERASURE_LEDGER_KEYS_JSON: randomKeyring(),
  };
}

export interface TestEvent {
  event_type: string;
  payload: Row;
  event_id?: string;
  occurred_at?: string;
  provenance?: string;
}

export interface IngestHarness {
  /** Runs as app_web on a single connection, so an accidental nested transaction hangs instead of passing. */
  db: Kysely<Database>;
  env: IngestEnv;
  /** SQL as `migrator` inside one tenant's RLS context, for arranging rows and checking effects. */
  sql: <T extends pg.QueryResultRow = Row>(orgId: string, text: string, values?: unknown[]) => Promise<T[]>;
  /** More app_web pools, for races. */
  connect: (max?: number) => Kysely<Database>;
  /** Sends one batch through the pipeline and returns the whole response. */
  send: (tenant: GoldenTenant, events: readonly TestEvent[], options?: SendOptions) => Promise<IngestBatchResponse>;
  /** The reason code of each event of one batch. */
  reasons: (tenant: GoldenTenant, events: readonly TestEvent[], options?: SendOptions) => Promise<ReasonCode[]>;
  setManifest: (tenant: GoldenTenant, change: Partial<ConnectorCapabilityManifest>) => Promise<void>;
  close: () => Promise<void>;
}

export interface SendOptions {
  db?: Kysely<Database>;
  env?: IngestEnv;
  receivedAt?: string;
  sentAt?: string;
}

/** Everything in the golden fixtures happens between September and November 2026. */
export const NOON = '2026-10-01T12:00:00Z';
const RECEIVED_AT = '2026-12-01T00:00:00.000Z';

/** Gives the tenant's connection every capability that its own conversion manifest leaves out. */
export const ALL_CAPABILITIES = {
  supports_arrival_logging: true,
  supports_multi_touch: true,
  supports_stage_progress: true,
  supports_origin_reminders: true,
  supports_self_report: true,
  supports_opt_out: true,
  supports_erasure_webhook: true,
} satisfies Partial<ConnectorCapabilityManifest>;

export async function createIngestHarness(templateDatabase: string, tenants: readonly GoldenTenant[]): Promise<IngestHarness> {
  const scratch = await createScratchDatabase(templateDatabase);
  const migrator = new pg.Client({ connectionString: scratch.migratorUrl });
  const pools: Kysely<Database>[] = [];
  const connect = (max = 1) => {
    const db = createDb(createAppWebPool({ connectionString: scratch.appWebUrl, max, statementTimeoutMs: 10_000 }));
    pools.push(db);
    return db;
  };
  const close = async () => {
    await Promise.all(pools.map((db) => db.destroy()));
    await migrator.end();
    await scratch.drop();
  };
  const sql: IngestHarness['sql'] = async <T extends pg.QueryResultRow>(orgId: string, text: string, values: unknown[] = []) => {
    await migrator.query('begin');
    try {
      await migrator.query(`select set_config('app.org_id', $1, true)`, [orgId]);
      const { rows } = await migrator.query<T>(text, values);
      await migrator.query('commit');
      return rows;
    } catch (error) {
      await migrator.query('rollback');
      throw error;
    }
  };

  const db = connect();
  const env = testEnv(tenants.map((tenant) => tenant.orgId));
  const send: IngestHarness['send'] = (tenant, events, options = {}) => {
    const receivedAt = options.receivedAt ?? RECEIVED_AT;
    return ingestEventBatch(
      { db: options.db ?? db, env: options.env ?? env },
      { orgId: tenant.orgId, apiKeyId: uuidv7(), apiKeyProgramId: tenant.programId, connectorId: tenant.connectionId, receivedAt },
      {
        schema_version: 1,
        program_key: tenant.programKey,
        batch_id: uuidv7(),
        sent_at: options.sentAt ?? receivedAt,
        events: events.map((event) => ({ event_id: uuidv7(), occurred_at: NOON, provenance: 'origin_measured', ...event })),
      },
    );
  };
  try {
    await migrator.connect();
    for (const tenant of tenants) await seedGoldenTenant(migrator, tenant.fixture);
  } catch (error) {
    await close();
    throw error;
  }
  return {
    db, env, sql, connect, send, close,
    reasons: async (...args) => (await send(...args)).results.map((result) => result.reason_code),
    setManifest: async (tenant, change) => {
      await sql(tenant.orgId, 'update connection set capability_manifest_json = $2 where id = $1', [tenant.connectionId, { ...tenant.manifest, ...change }]);
    },
  };
}

async function seedGoldenTenant(client: pg.Client, fixture: TenantFixture): Promise<void> {
  await client.query('begin'); // one transaction: some foreign keys and triggers are deferred
  await client.query(`select set_config('app.org_id', $1, true)`, [fixture.org_id]);
  for (const { table, rows } of fixture.tables) {
    const target = table.split('.').map((part) => pg.escapeIdentifier(part)).join('.');
    for (const row of rows) {
      const columns = Object.keys(row).map((column) => pg.escapeIdentifier(column)).join(', ');
      const places = Object.keys(row).map((_, i) => `$${i + 1}`).join(', ');
      await client.query(`insert into ${target} (${columns}) values (${places})`, Object.values(row));
    }
  }
  await client.query('commit');
}

/** An opaque pseudonym as the SDK would derive it, without revealing which key made it. */
export function subjectId(n: number): string {
  return `v1_${n.toString(16).padStart(64, '0')}`;
}

export function mintRef(
  env: IngestEnv,
  tenant: Pick<GoldenTenant, 'orgId' | 'refCode'>,
  options: { source?: 'edge' | 'origin'; at?: string; clickId?: string; ref7?: string; isNurture?: boolean } = {},
): string {
  const source = options.source ?? 'edge';
  const ring = (source === 'edge' ? env.CLICK_REF_EDGE_KEYS_JSON : env.CLICK_REF_ORIGIN_KEYS_JSON)[tenant.orgId];
  const entry = ring?.keys[String(ring.active_kid)];
  if (!ring || !entry) throw new Error('no key for this tenant');
  return encodeSignedRef({
    orgId: tenant.orgId,
    ref7: options.ref7 ?? tenant.refCode,
    mintSource: source,
    kid: ring.active_kid,
    key: Buffer.from(entry.key_b64, 'base64'),
    tsUnix: Date.parse(options.at ?? NOON) / 1000,
    isNurture: options.isNurture ?? false,
    clickId: options.clickId ?? generateClickId(),
  });
}

export function bind(subject: number, ref: string | null, over: Row = {}): TestEvent {
  return {
    event_type: 'touch.bound',
    payload: {
      identity_namespace: 'origin', external_subject_id: subjectId(subject), ref, click_id: null, via: null, arrived_at: NOON, carried_by: 'url',
      ref_integrity: 'signed_click', registry_status: 'verified', touch_class: 'click', is_nurture: false, ...over,
    },
  };
}

export function stage(subject: number, stageKey: string, action = 'entered', over: Row = {}): TestEvent {
  return {
    event_type: 'stage.entered',
    payload: { identity_namespace: 'origin', external_subject_id: subjectId(subject), stage_key: stageKey, state_action: action, ...over },
  };
}

export function arrival(ref: string | null, over: Row = {}): TestEvent {
  return {
    event_type: 'arrival',
    payload: {
      ref, click_id: null, click_origin: 'origin_arrival', via: null, carry: false, traffic_class: 'human', device_class: 'mobile',
      ref_integrity: 'origin_signed', registry_status: 'verified', ...over,
    },
  };
}

export function forget(subject: number, reason: 'erased' | 'opt_out', over: Row = {}): TestEvent {
  return {
    event_type: 'subject.deleted',
    payload: { identity_namespace: 'origin', external_subject_id: subjectId(subject), reason, requested_at: NOON, ...over },
  };
}
