import { randomBytes } from 'node:crypto';
import type { ConnectorCapabilityManifest, HmacKeyring, Role } from '@waggle/contracts';
import { createAppWebPool, createDb, type Database } from '@waggle/db';
// Declares the type of inject('templateDatabase') for every test that uses this harness.
import type {} from '@waggle/db/testing/global-setup';
import { createScratchDatabase } from '@waggle/db/testing/scratch';
import { inTenant, type SeededTenant, seedTenant } from '@waggle/db/testing/seed';
import type { Kysely } from 'kysely';
import pg from 'pg';
import { v7 as uuidv7 } from 'uuid';
import type { SessionAuthDeps } from '../session';

/** One scratch database, two tenants and an app_web pool. For integration tests only. */
export interface AuthHarness {
  /** Unprivileged app_web role. One connection by default, so a nested transaction would hang the test. */
  db: Kysely<Database>;
  env: SessionAuthDeps['env'];
  /** Second app_web connections, for races. */
  connectAsWeb: () => Promise<pg.Client>;
  /** Synthetic setup only; assertions go through `db`. */
  migrator: pg.Client;
  a: SeededTenant;
  b: SeededTenant;
  createUser: () => Promise<string>;
  /** Replaces the roles a user holds. `grant` applies to the tenant's seeded program. */
  setRoles: (tenant: SeededTenant, userId: string, roles: { member?: RoleSpec; grant?: RoleSpec }) => Promise<void>;
  setReviewWindow: (tenant: SeededTenant, open: boolean) => Promise<void>;
  /** Replaces the manifest of the tenant's seeded connection, also by one that the API would refuse. */
  setManifest: (tenant: SeededTenant, manifest: object) => Promise<void>;
  auditOf: (tenant: SeededTenant) => Promise<AuditRow[]>;
  close: () => Promise<void>;
}

export type RoleSpec = Role | { role: Role; canExport: boolean };
export interface AuditRow {
  action: string;
  actor_user_id: string | null;
  target_type: string;
  target_id: string;
  reason: string | null;
  metadata_json: Record<string, unknown>;
}

/**
 * An origin that reports conversions, which an ingest key needs. The seeded connection stores a partial manifest
 * instead, and has to keep logging arrivals for the sake of its direct placement.
 */
export const CONVERSION_MANIFEST: ConnectorCapabilityManifest = {
  supports_arrival_logging: true, supports_edge_wrap: false, supports_first_party_cookie: false, supports_login_state_carry: false,
  supports_multi_touch: false, supports_stage_progress: false, supports_incomplete_pii_lookup: false, supports_origin_reminders: false,
  supports_self_report: false, supports_decision_blindness: false, supports_opt_out: false, supports_erasure_webhook: false,
  supports_repeat_conversions: false, audience_age_policy: 'adult_18_plus', data_provenance_class: 'origin_measured', required_retention_rules: [],
};

export function syntheticAuthEnv(): SessionAuthDeps['env'] {
  return {
    BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
    BETTER_AUTH_URL: 'https://app.example.invalid',
    GOOGLE_CLIENT_ID: 'synthetic-client',
    GOOGLE_CLIENT_SECRET: randomBytes(16).toString('hex'),
  };
}

export function syntheticKeyring(kid = 7): HmacKeyring {
  const entry = { key_b64: randomBytes(32).toString('base64'), valid_from: '2026-01-01T00:00:00Z', verify_until: null };
  return { active_kid: kid, keys: { [String(kid)]: entry } };
}

export async function createAuthHarness(templateDatabase: string, { poolMax = 1 } = {}): Promise<AuthHarness> {
  const scratch = await createScratchDatabase(templateDatabase);
  const migrator = new pg.Client({ connectionString: scratch.migratorUrl });
  await migrator.connect();
  const db = createDb(createAppWebPool({ connectionString: scratch.appWebUrl, max: poolMax, statementTimeoutMs: 10_000 }));
  const a = await seedTenant(migrator, 'tenant-a', 'AAAAAA1');
  const b = await seedTenant(migrator, 'tenant-b', 'BBBBBB1');
  const spec = (value: RoleSpec) => (typeof value === 'string' ? { role: value, canExport: false } : value);

  return {
    db,
    env: syntheticAuthEnv(),
    migrator,
    a,
    b,
    async connectAsWeb() {
      const client = new pg.Client({ connectionString: scratch.appWebUrl });
      await client.connect();
      return client;
    },
    async createUser() {
      const id = uuidv7();
      await migrator.query(`insert into auth."user" (id, name, email, "emailVerified") values ($1, 'Synthetic User', $2, true)`, [id, `${id}@example.invalid`]);
      return id;
    },
    setRoles: (tenant, userId, { member, grant }) =>
      inTenant(migrator, tenant.orgId, async () => {
        await migrator.query('delete from program_role_grant where user_id = $1', [userId]);
        await migrator.query('delete from membership where user_id = $1', [userId]);
        if (member) {
          const { role, canExport } = spec(member);
          await migrator.query('insert into membership (org_id, user_id, role, can_export_contacts) values ($1, $2, $3, $4)', [tenant.orgId, userId, role, canExport]);
        }
        if (grant) {
          const { role, canExport } = spec(grant);
          await migrator.query(
            'insert into program_role_grant (org_id, program_id, user_id, role, can_export_contacts) values ($1, $2, $3, $4, $5)',
            [tenant.orgId, tenant.programId, userId, role, canExport]);
        }
      }),
    setReviewWindow: (tenant, open) =>
      inTenant(migrator, tenant.orgId, async () => {
        await migrator.query('update program set review_window_active = $1 where id = $2', [open, tenant.programId]);
      }),
    setManifest: (tenant, manifest) =>
      inTenant(migrator, tenant.orgId, async () => {
        await migrator.query('update connection set capability_manifest_json = $1 where id = $2', [JSON.stringify(manifest), tenant.connectionId]);
      }),
    auditOf: (tenant) =>
      inTenant(migrator, tenant.orgId, async () =>
        (await migrator.query<AuditRow>(
          'select action, actor_user_id, target_type, target_id, reason, metadata_json from audit_log order by created_at, id')).rows),
    async close() {
      await Promise.all([db.destroy(), migrator.end()]);
      await scratch.drop();
    },
  };
}
