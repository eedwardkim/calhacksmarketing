import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { generateDatabaseTypes } from './codegen';
import { MIGRATIONS_DIR } from './migrator';
import { createScratchDatabase, type ScratchDatabase } from './testing/scratch';

const INFRA_TABLES = ['edge_unknown_ref_daily', 'r2_replay_object', 'schema_migrations'];
const RESOLVERS = [
  'count_default_partition_rows', 'list_active_org_ids', 'list_compliance_org_ids', 'list_edge_host_bindings', 'list_user_memberships',
  'resolve_api_key', 'resolve_connection_for_webhook', 'resolve_short_binding',
];

let scratch: ScratchDatabase;
let db: pg.Client;
beforeAll(async () => {
  scratch = await createScratchDatabase(inject('templateDatabase'));
  db = new pg.Client({ connectionString: scratch.migratorUrl });
  await db.connect();
});
afterAll(async () => {
  await db?.end();
  await scratch?.drop();
});

describe('roles', () => {
  it('has exactly the four canonical roles with exact attributes', async () => {
    const { rows } = await db.query(`
      select rolname, rolcanlogin, rolsuper, rolbypassrls, rolinherit, rolcreatedb, rolcreaterole, rolreplication
      from pg_roles where rolname in ('migrator', 'app_web', 'app_worker', 'waggle_resolver') order by rolname`);
    const login = { rolcanlogin: true, rolsuper: false, rolbypassrls: false, rolinherit: true, rolcreatedb: false, rolcreaterole: false, rolreplication: false };
    expect(rows).toEqual([
      { rolname: 'app_web', ...login },
      { rolname: 'app_worker', ...login },
      { rolname: 'migrator', ...login },
      { rolname: 'waggle_resolver', ...login, rolcanlogin: false, rolbypassrls: true, rolinherit: false },
    ]);
  });

  it('lets migrator SET ROLE to the resolver without inheriting BYPASSRLS', async () => {
    const { rows } = await db.query(`
      select member::regrole::text as member, inherit_option, set_option, admin_option
      from pg_auth_members where roleid = 'waggle_resolver'::regrole`);
    expect(rows).toEqual([{ member: 'migrator', inherit_option: false, set_option: true, admin_option: false }]);
  });
});

describe('0001_b0_core.sql', () => {
  it('contains no credentials and creates no roles', async () => {
    const sql = await readFile(join(MIGRATIONS_DIR, '0001_b0_core.sql'), 'utf8');
    expect(sql).not.toMatch(/\b(create|alter)\s+(role|user)\b/i);
    expect(sql).not.toMatch(/\bpassword\s+('|\$)/i);
    expect(sql).not.toMatch(/\bset\s+(local\s+)?role\b/i);
  });

  it('keeps the generated Kysely types in sync', async () => {
    const committed = await readFile(new URL('./database.ts', import.meta.url), 'utf8');
    expect(await generateDatabaseTypes(db)).toBe(committed);
  });

  it('never generates tenant primary keys in the database', async () => {
    const { rows } = await db.query(`
      select c.relname from pg_attrdef d join pg_class c on c.oid = d.adrelid
      join pg_attribute a on a.attrelid = c.oid and a.attnum = d.adnum
      where c.relnamespace = 'public'::regnamespace and a.attname = 'id'`);
    expect(rows).toEqual([]);
  });
});

describe('row level security coverage', () => {
  it('forces RLS with a policy on every tenant table and partition', async () => {
    const { rows } = await db.query<{ relname: string }>(`
      select c.relname from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
        and not (c.relrowsecurity and c.relforcerowsecurity and exists (select 1 from pg_policy p where p.polrelid = c.oid))
      order by 1`);
    expect(rows.map((row) => row.relname)).toEqual(INFRA_TABLES);
  });

  it.each(['event', 'event_dedupe'])('has 24 consecutive UTC months plus a default for %s', async (parent) => {
    const { rows } = await db.query<{ relname: string; bound: string; forced: boolean; tenant_policy: boolean }>(`
      select c.relname, pg_get_expr(c.relpartbound, c.oid) as bound, c.relforcerowsecurity as forced,
        exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polname = 'tenant_isolation') as tenant_policy
      from pg_inherits i join pg_class c on c.oid = i.inhrelid
      where i.inhparent = $1::regclass order by c.relname`, [parent]);
    const months = Array.from({ length: 24 }, (_, i) => new Date(Date.UTC(2026, i, 1)).toISOString().slice(0, 7));
    expect(rows.map((row) => row.relname)).toEqual([...months.map((m) => `${parent}_${m.replace('-', '_')}`), `${parent}_default`]);
    expect(rows.every((row) => row.forced && row.tenant_policy)).toBe(true);
    expect(rows.at(-1)?.bound).toBe('DEFAULT');
  });

  it('adds the two migrator drain policies to the default partitions only', async () => {
    const { rows } = await db.query(`
      select polrelid::regclass::text as "table", polname, polcmd, polroles::regrole[]::text as roles
      from pg_policy where polname like 'default_drain%' order by 1, 2`);
    expect(rows).toEqual(['event_dedupe_default', 'event_default'].flatMap((table) => [
      { table, polname: 'default_drain_migrator_delete', polcmd: 'd', roles: '{migrator}' },
      { table, polname: 'default_drain_migrator_select', polcmd: 'r', roles: '{migrator}' },
    ]));
  });

  it('uses command-correct host policies', async () => {
    const { rows } = await db.query(`
      select polname, polcmd, polqual is not null as has_using, polwithcheck is not null as has_check
      from pg_policy where polrelid = 'host'::regclass order by polname`);
    expect(rows).toEqual([
      { polname: 'host_shared_migrator', polcmd: '*', has_using: true, has_check: true },
      { polname: 'host_tenant_delete', polcmd: 'd', has_using: true, has_check: false },
      { polname: 'host_tenant_insert', polcmd: 'a', has_using: false, has_check: true },
      { polname: 'host_tenant_select', polcmd: 'r', has_using: true, has_check: false },
      { polname: 'host_tenant_update', polcmd: 'w', has_using: true, has_check: true },
    ]);
  });
});

describe('privileges', () => {
  it('has eight locked-down resolvers owned by waggle_resolver', async () => {
    const { rows } = await db.query<{ proname: string; prosecdef: boolean; proconfig: string[]; public_execute: boolean; web: boolean; worker: boolean }>(`
      select proname, prosecdef, proconfig, has_function_privilege('app_web', oid, 'execute') as web,
        has_function_privilege('app_worker', oid, 'execute') as worker,
        exists (select 1 from aclexplode(proacl) a where a.grantee = 0) as public_execute
      from pg_proc where pronamespace = 'public'::regnamespace and proowner = 'waggle_resolver'::regrole order by proname`);
    expect(rows.map((row) => row.proname)).toEqual(RESOLVERS);
    const workerOnly = new Set(['count_default_partition_rows', 'list_active_org_ids', 'list_compliance_org_ids']);
    for (const row of rows) {
      expect(row).toMatchObject({
        prosecdef: true, proconfig: ['search_path=public, pg_temp'], public_execute: false,
        web: !workerOnly.has(row.proname), worker: workerOnly.has(row.proname),
      });
    }
  });

  it('gives waggle_resolver SELECT on nine tables and no write privilege anywhere', async () => {
    const { rows } = await db.query<{ relname: string; privilege: string }>(`
      select c.relname, a.privilege_type as privilege from pg_class c cross join lateral aclexplode(c.relacl) a
      where a.grantee = 'waggle_resolver'::regrole order by 1, 2`);
    expect(rows).toEqual([
      'api_key', 'connection', 'event_dedupe_default', 'event_default', 'host', 'membership', 'organization', 'placement_ref', 'short_binding',
    ].map((relname) => ({ relname, privilege: 'SELECT' })));
    const { rows: owned } = await db.query(`select 1 from pg_class where relowner = 'waggle_resolver'::regrole`);
    expect(owned).toEqual([]);
  });

  it('gives runtime roles no DDL, no TRUNCATE and no privilege on monthly partitions', async () => {
    const { rows } = await db.query<Record<string, boolean>>(`
      select r.rolname,
        has_schema_privilege(r.rolname, 'public', 'create') or has_schema_privilege(r.rolname, 'graphile_worker', 'create')
          or has_schema_privilege(r.rolname, 'auth', 'create') or has_database_privilege(r.rolname, current_database(), 'create') as ddl,
        exists (select 1 from pg_class c cross join lateral aclexplode(c.relacl) a
          where a.grantee = r.oid and a.privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER')) as extra,
        exists (select 1 from pg_class c cross join lateral aclexplode(c.relacl) a
          where a.grantee = r.oid and c.relispartition and c.relname not in ('event_default', 'event_dedupe_default')) as partitions
      from pg_roles r where r.rolname in ('app_web', 'app_worker') order by 1`);
    expect(rows).toEqual(['app_web', 'app_worker'].map((rolname) => ({ rolname, ddl: false, extra: false, partitions: false })));
  });

  it('scopes auth, graphile_worker and the infrastructure tables to the right role', async () => {
    const { rows } = await db.query(`
      select has_schema_privilege('app_web', 'auth', 'usage') as web_auth, has_schema_privilege('app_worker', 'auth', 'usage') as worker_auth,
        has_schema_privilege('app_web', 'graphile_worker', 'usage') as web_graphile, has_schema_privilege('app_worker', 'graphile_worker', 'usage') as worker_graphile,
        has_table_privilege('app_web', 'r2_replay_object', 'select,insert,update,delete') as web_r2,
        has_table_privilege('app_worker', 'r2_replay_object', 'select') as worker_r2,
        has_table_privilege('app_web', 'edge_unknown_ref_daily', 'delete') as web_unknown_delete,
        has_table_privilege('app_worker', 'edge_unknown_ref_daily', 'insert') as worker_unknown_insert,
        has_table_privilege('app_worker', 'edge_unknown_ref_daily', 'update') as worker_unknown_update,
        has_table_privilege('app_web', 'schema_migrations', 'select,insert,update,delete') as web_migrations,
        has_table_privilege('app_web', 'audit_log', 'update,delete,truncate') as web_audit_rewrite,
        has_table_privilege('app_worker', 'audit_log', 'update,delete,truncate') as worker_audit_rewrite,
        has_function_privilege('app_worker', 'enqueue_worker_job(text,jsonb,timestamptz,text,text)', 'execute') as worker_enqueue`);
    expect(rows[0]).toEqual({
      web_auth: true, worker_auth: false, web_graphile: false, worker_graphile: true, web_r2: false, worker_r2: true,
      web_unknown_delete: false, worker_unknown_insert: true, worker_unknown_update: true, web_migrations: false,
      web_audit_rewrite: false, worker_audit_rewrite: false, worker_enqueue: false,
    });
  });
});
