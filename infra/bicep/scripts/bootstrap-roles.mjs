// Creates the four canonical roles and the application database on Azure PostgreSQL 16 (V3 §5.1).
// Safe to run repeatedly. Usage and order: docs/deploy/provision.md
//
// infra/docker/pg-init/00-roles.sh does the same as a superuser. The Azure administrator is not one:
// PostgreSQL refuses it log_statement and any mention of [NO]SUPERUSER, so this script relies on the
// defaults of CREATE ROLE and reads every attribute back at the end.
//
// Connection: PGHOST, PGUSER, PGPASSWORD, optional PGPORT. TLS is verified unless the host is loopback.
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import pg from 'pg';

const DATABASE = 'waggle';
const LOGIN_ROLES = { migrator: 'MIGRATOR_DB_PASSWORD', app_web: 'APP_WEB_DB_PASSWORD', app_worker: 'APP_WORKER_DB_PASSWORD' };

class BootstrapError extends Error {}

function required(name) {
  const value = process.env[name];
  if (!value) throw new BootstrapError(`${name} is not set`);
  return value;
}

/** The server receives this verifier instead of the password, so no statement log can contain it. */
function scramVerifier(password) {
  const iterations = 4096;
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const hmac = (text) => createHmac('sha256', salted).update(text).digest();
  const storedKey = createHash('sha256').update(hmac('Client Key')).digest('base64');
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey}:${hmac('Server Key').toString('base64')}`;
}

function readVerifiers() {
  const passwords = Object.entries(LOGIN_ROLES).map(([role, variable]) => {
    const password = required(variable);
    // Passwords become part of connection URLs.
    if (!/^[A-Za-z0-9_-]{24,}$/.test(password)) {
      throw new BootstrapError(`${variable} must have at least 24 characters, only letters, digits, - and _`);
    }
    return [role, password];
  });
  if (new Set(passwords.map(([, password]) => password)).size !== passwords.length) {
    throw new BootstrapError('every role needs its own password');
  }
  return passwords.map(([role, password]) => [role, scramVerifier(password)]);
}

async function createRoles(db, verifiers) {
  const { rows } = await db.query('SELECT rolname FROM pg_roles');
  const existing = new Set(rows.map((row) => row.rolname));
  for (const [role, verifier] of verifiers) {
    await db.query(`${existing.has(role) ? 'ALTER' : 'CREATE'} ROLE ${role} LOGIN INHERIT NOCREATEDB NOCREATEROLE PASSWORD ${pg.escapeLiteral(verifier)}`);
  }
  // No login and no password. BYPASSRLS is reachable only through the resolver functions this role owns.
  await db.query(`${existing.has('waggle_resolver') ? 'ALTER' : 'CREATE'} ROLE waggle_resolver NOLOGIN NOINHERIT NOCREATEDB NOCREATEROLE BYPASSRLS PASSWORD NULL`);
  await db.query('GRANT waggle_resolver TO migrator WITH INHERIT FALSE, SET TRUE');
}

/** A non-superuser may hand a database to migrator only while it can SET ROLE to it. */
async function createDatabase(db) {
  await db.query('GRANT migrator TO CURRENT_USER WITH INHERIT FALSE, SET TRUE');
  try {
    const { rows } = await db.query('SELECT datdba::regrole::text AS owner FROM pg_database WHERE datname = $1', [DATABASE]);
    if (rows.length === 0) await db.query(`CREATE DATABASE ${DATABASE} OWNER migrator`);
    else if (rows[0].owner !== 'migrator') await db.query(`ALTER DATABASE ${DATABASE} OWNER TO migrator`);
    await db.query('SET ROLE migrator');
    await db.query(`GRANT CONNECT ON DATABASE ${DATABASE} TO app_web, app_worker`);
  } finally {
    await db.query('RESET ROLE');
    await db.query('REVOKE migrator FROM CURRENT_USER GRANTED BY CURRENT_USER');
  }
}

async function findProblems(db) {
  const { rows } = await db.query(`
    WITH expected (role, login, inherit, bypass) AS (VALUES
      ('migrator', true, true, false), ('app_web', true, true, false),
      ('app_worker', true, true, false), ('waggle_resolver', false, false, true))
    SELECT 'role ' || e.role || ' does not have the expected attributes' AS problem
    FROM expected e LEFT JOIN pg_roles r ON r.rolname = e.role
    WHERE (r.rolcanlogin, r.rolinherit, r.rolbypassrls, r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication)
      IS DISTINCT FROM (e.login, e.inherit, e.bypass, false, false, false, false)
    UNION ALL
    SELECT 'waggle_resolver must be granted to migrator WITH INHERIT FALSE, SET TRUE'
    WHERE (SELECT count(*) FILTER (WHERE set_option AND NOT inherit_option AND NOT admin_option) = count(*) AND count(*) > 0
      FROM pg_auth_members WHERE roleid = 'waggle_resolver'::regrole AND member = 'migrator'::regrole) IS NOT TRUE
    UNION ALL
    SELECT member::regrole || ' must not be a member of ' || roleid::regrole FROM pg_auth_members
    WHERE member IN ('app_web'::regrole, 'app_worker'::regrole)
      OR (member = 'migrator'::regrole AND roleid <> 'waggle_resolver'::regrole)
    UNION ALL
    SELECT 'database ${DATABASE} must be owned by migrator'
    WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '${DATABASE}' AND datdba = 'migrator'::regrole)`);
  return rows.map((row) => row.problem);
}

async function main() {
  const host = required('PGHOST');
  const user = required('PGUSER');
  const password = required('PGPASSWORD');
  const verifiers = readVerifiers();
  const loopback = ['localhost', '127.0.0.1', '::1'].includes(host);
  const db = new pg.Client({
    host, user, password, port: Number(process.env.PGPORT ?? 5432), database: 'postgres',
    ssl: loopback ? false : { rejectUnauthorized: true }, connectionTimeoutMillis: 15_000, application_name: 'waggle-bootstrap',
  });
  await db.connect();
  try {
    const { rows } = await db.query(`SELECT current_setting('server_version_num')::int AS version`);
    if (rows[0].version < 160000) throw new BootstrapError('PostgreSQL 16 or newer is required');
    await createRoles(db, verifiers);
    await createDatabase(db);
    const problems = await findProblems(db);
    if (problems.length > 0) throw new BootstrapError(problems.join('; '));
  } finally {
    await db.end();
  }
}

try {
  await main();
  process.stdout.write(`bootstrap-roles: 4 roles and database ${DATABASE} are configured and verified\n`);
} catch (error) {
  // A connection error names the server, and a query error can quote the statement. Only the code is printed.
  const reason = error instanceof BootstrapError ? error.message : `database error ${error?.code ?? 'unknown'}`;
  process.stderr.write(`bootstrap-roles: ${reason}\n`);
  process.exitCode = 1;
}
