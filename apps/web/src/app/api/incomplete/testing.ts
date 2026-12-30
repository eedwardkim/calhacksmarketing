import { createAuthGuardPort, createRateLimitPort } from '@waggle/auth';
import { syntheticAuthEnv } from '@waggle/auth/testing/harness';
import { createTestSession } from '@waggle/auth/testing/session';
import type { Role } from '@waggle/contracts/enums';
import { deriveExternalSubjectId } from '@waggle/conversion-sdk';
import { type OriginSimulator, startOriginSimulator } from '@waggle/simulator';
import { v7 as uuidv7 } from 'uuid';
import { createHarness, idOf, type TenantName, TENANTS } from '../programs/_shared/testing';
import type { IncompleteDeps, IncompleteEnv } from './access';
import { createIncompleteHandlers } from './handlers';

// Test support for the /api/incomplete routes. No route imports it. The guard, the sessions, the limits, the
// database and the origin are real; only the clock of a sign-in and the network path are chosen here.

export const ORG = TENANTS.hive.org_id;
export const PROGRAM = '01940000-0000-7000-8002-000000000001';
export const SIBLING_PROGRAM = '01940000-0000-7000-8002-000000000002';
export const CONNECTION = '01940000-0000-7000-8005-000000000001';
export const OTHER_ORG = TENANTS.nonHive.org_id;
export const OTHER_PROGRAM = idOf('nonHive', 'program');

export const APP_ORIGIN = 'https://app.example.invalid';
export type RouteName = 'list' | 'export' | 'reminders';
export const REASON = 'Weekly outreach call';

export const reminderBody = (patch: object = {}) => ({
  program_id: PROGRAM, idempotency_key: uuidv7(), dry_run: true, template_key: 'finish_form', holdout_percent: 0, is_final_deadline: false,
  campaign_key: 'week-3', max_recipients: 2000, ...patch,
});
/** A valid body for every route. */
export const bodyOf = (route: RouteName, patch: object = {}): object =>
  route === 'reminders' ? reminderBody(patch) : { program_id: PROGRAM, ...(route === 'export' ? { reason: REASON } : {}), ...patch };

export interface RoleSpec {
  tenant?: TenantName;
  member?: Role;
  grant?: Role;
  programId?: string;
  canExport?: boolean;
}

export async function createIncompleteHarness({ people = 25 }: { people?: number } = {}) {
  const harness = await createHarness();
  const origin: OriginSimulator = await startOriginSimulator({ tenant: 'org_hive_demo', incompletePeople: people });
  await harness.sql(ORG, `update connection set status = 'active' where id = $1`, [CONNECTION]);
  const auth = syntheticAuthEnv();
  const env: IncompleteEnv = {
    BETTER_AUTH_URL: APP_ORIGIN,
    INCOMPLETE_ORIGIN_URL: origin.url,
    INCOMPLETE_SERVICE_TOKEN: origin.keys.incompleteServiceToken,
    INCOMPLETE_ASSERTION_KID: origin.keys.assertion.kid,
    INCOMPLETE_ASSERTION_PRIVATE_KEY_B64: origin.keys.assertion.privateKeyB64,
    INCOMPLETE_ALLOWED_ORG_ID: ORG,
    INCOMPLETE_ALLOWED_CONNECTION_ID: CONNECTION,
  };
  const outbound: { url: string; init: RequestInit }[] = [];
  const deps: IncompleteDeps = {
    db: harness.db,
    authGuard: createAuthGuardPort({ db: harness.db, env: auth }),
    rateLimit: createRateLimitPort({ db: harness.db }),
    env,
    now: () => new Date(),
    fetch: async (input, init) => {
      outbound.push({ url: String(input), init: init ?? {} });
      return fetch(input, init);
    },
  };

  async function createUser({ tenant = 'hive', member, grant, programId = PROGRAM, canExport = false }: RoleSpec): Promise<string> {
    const id = uuidv7();
    const orgId = TENANTS[tenant].org_id;
    await harness.sql(orgId, `insert into auth."user" (id, name, email, "emailVerified") values ($1, 'Synthetic User', $2, true)`, [id, `${id}@example.invalid`]);
    if (member) await harness.sql(orgId, 'insert into membership (org_id, user_id, role) values ($1, $2, $3)', [orgId, id, member]);
    if (grant) {
      await harness.sql(orgId, 'insert into program_role_grant (org_id, program_id, user_id, role, can_export_contacts) values ($1, $2, $3, $4, $5)', [
        orgId, programId, id, grant, canExport,
      ]);
    }
    return id;
  }

  /** Calls a route the way the app does, as a user who signed in `signedInSecondsAgo`. */
  async function call(
    route: RouteName,
    userId: string | null,
    body: object = bodyOf(route),
    options: { orgId?: string | null; signedInSecondsAgo?: number; headers?: Record<string, string>; deps?: Partial<IncompleteDeps> } = {},
  ) {
    const { orgId = ORG, signedInSecondsAgo = 0 } = options;
    const headers = new Headers({ 'content-type': 'application/json', origin: APP_ORIGIN, 'sec-fetch-site': 'same-origin' });
    if (orgId !== null) headers.set('x-waggle-org-id', orgId);
    if (userId !== null) headers.set('cookie', await createTestSession({ db: harness.db, env: auth }, userId, new Date(Date.now() - signedInSecondsAgo * 1000)));
    Object.entries(options.headers ?? {}).forEach(([name, value]) => headers.set(name, value));
    const request = new Request(`${APP_ORIGIN}/api/incomplete`, { method: 'POST', headers, body: JSON.stringify(body) });
    const response = await createIncompleteHandlers({ ...deps, ...options.deps })[route](request);
    const text = await response.text();
    const isJson = response.headers.get('content-type')?.startsWith('application/json') ?? false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests assert on many response shapes
    return { status: response.status, headers: response.headers, text, json: (isJson ? JSON.parse(text) : null) as any };
  }

  /** Gives `person-n` of the origin a subject row, a started conversion and, if asked, a touch with these columns. */
  async function knowPerson(n: number, { touch = false }: { touch?: boolean | Record<string, unknown> } = {}): Promise<{ subjectId: string; conversionId: string; touchId: string }> {
    const { externalSubjectId } = deriveExternalSubjectId(origin.keys.subject, origin.config.identityNamespace, `person-${n}`);
    const ids = { subjectId: uuidv7(), conversionId: uuidv7(), touchId: uuidv7() };
    await harness.sql(
      ORG,
      `insert into subject (org_id, id, identity_namespace, external_subject_id, hmac_key_version, first_seen_program_id) values ($1, $2, $3, $4, 1, $5)`,
      [ORG, ids.subjectId, origin.config.identityNamespace, externalSubjectId, PROGRAM],
    );
    await harness.sql(
      ORG,
      `insert into conversion (org_id, id, program_id, subject_id, stage_id, entered_at, current_state) values ($1, $2, $3, $4, $5, now(), 'active')`,
      [ORG, ids.conversionId, PROGRAM, ids.subjectId, idOf('hive', 'program_stage', { key: 'started' })],
    );
    if (touch) {
      const columns = {
        org_id: ORG, id: ids.touchId, program_id: PROGRAM, subject_id: ids.subjectId, placement_ref_id: idOf('hive', 'placement_ref'),
        touch_type: 'click', touch_class: 'click', click_origin: 'edge_redirect', carried_by: 'url', ref_integrity: 'registry_bare',
        registry_status: 'verified', is_nurture: false, arrived_at: new Date(Date.now() - 3_600_000), bound_at: new Date(),
        ...(typeof touch === 'object' ? touch : {}),
      };
      const names = Object.keys(columns);
      await harness.sql(ORG, `insert into touch (${names.join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(columns));
    }
    return ids;
  }

  const audits = (orgId = ORG) =>
    harness.sql<{ action: string; reason: string | null; row_count: number | null; target_id: string; actor_user_id: string; metadata_json: Record<string, unknown> }>(
      orgId, 'select action, reason, row_count, target_id, actor_user_id, metadata_json from audit_log order by created_at, id',
    );

  return {
    ...harness, origin, env, deps, outbound, createUser, call, knowPerson, audits,
    close: async () => {
      await origin.close();
      await harness.close();
    },
  };
}
export type IncompleteHarness = Awaited<ReturnType<typeof createIncompleteHarness>>;
