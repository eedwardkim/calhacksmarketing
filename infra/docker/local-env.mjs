// Prints throwaway secrets for the local Compose stack. Nothing here is valid anywhere else.
//   node infra/docker/local-env.mjs > "$HOME/.waggle-local.env"
//   docker compose --env-file "$HOME/.waggle-local.env" -f infra/docker/compose.yml up
// Keep the file outside the repository: scripts/verify/check-secrets.sh rejects environment files in the tree.
// Passwords are fixed when the database volume is created, so after a new file run `docker compose down -v`.
import { generateKeyPairSync, randomBytes } from 'node:crypto';

const VALID_FROM = '2026-01-01T00:00:00Z';
const WRAP_KID = 1; // names the public key's entry in the private key ring, so both must agree
const EXAMPLE_ORG_ID = '01940000-0000-7000-8000-000000000001';

const token = () => randomBytes(24).toString('base64url');
const key32 = () => randomBytes(32).toString('base64');
const keyring = (entry) => ({ active_kid: 1, keys: { 1: entry } });
const hmacKeyring = () => keyring({ key_b64: key32(), valid_from: VALID_FROM, verify_until: null });

const wrap = generateKeyPairSync('x25519').privateKey.export({ format: 'jwk' });
const publicKey = Buffer.from(wrap.x, 'base64url').toString('base64');
const privateKey = Buffer.from(wrap.d, 'base64url').toString('base64');

const passwords = {
  POSTGRES_PASSWORD: token(),
  MIGRATOR_DB_PASSWORD: token(),
  APP_WEB_DB_PASSWORD: token(),
  APP_WORKER_DB_PASSWORD: token(),
};

const variables = {
  ...passwords,

  // Compose builds its own URLs from the passwords. These two serve processes started on the host.
  DATABASE_URL: `postgres://app_web:${passwords.APP_WEB_DB_PASSWORD}@127.0.0.1:5432/waggle`,
  WORKER_DATABASE_URL: `postgres://app_worker:${passwords.APP_WORKER_DB_PASSWORD}@127.0.0.1:5432/waggle`,

  // web and worker
  VAULT_WRAP_PUBLIC_KEY_B64: publicKey,
  VAULT_WRAP_PUBLIC_KID: WRAP_KID,
  MESSAGE_HASH_KEY_B64: key32(),
  ERASURE_LEDGER_KEYS_JSON: hmacKeyring(),
  ERASURE_LEDGER_BACKEND: 'r2_s3',
  ERASURE_LEDGER_AUTH_MODE: 's3_keys',
  ERASURE_LEDGER_BUCKET: 'erasure-ledger',
  ERASURE_LEDGER_ENDPOINT: 'https://ledger.example.invalid',

  // web
  BETTER_AUTH_SECRET: token(),
  BETTER_AUTH_URL: 'http://localhost:3000',
  GOOGLE_CLIENT_ID: 'local-placeholder',
  GOOGLE_CLIENT_SECRET: token(),
  INGEST_HMAC_KEYS_JSON: hmacKeyring(),
  REGISTRY_SIGNING_KID: 1,
  REGISTRY_SIGNING_PRIVATE_KEY_B64: key32(),
  CLICK_REF_EDGE_KEYS_JSON: { [EXAMPLE_ORG_ID]: hmacKeyring() },
  CLICK_REF_ORIGIN_KEYS_JSON: { [EXAMPLE_ORG_ID]: hmacKeyring() },
  EDGE_INGEST_BEARER_TOKEN: token(),
  EDGE_INGEST_HMAC_SECRET: token(),
  CLOUDFLARE_ACCOUNT_ID: 'local-placeholder',
  CLOUDFLARE_API_TOKEN: token(),
  CLOUDFLARE_KV_NAMESPACE_ID: 'local-placeholder',
  INCOMPLETE_ORIGIN_URL: 'https://origin.example.invalid',
  // Empty on purpose: no organization may use the origin until somebody binds one.
  INCOMPLETE_ALLOWED_ORG_ID: '',
  INCOMPLETE_ALLOWED_CONNECTION_ID: '',
  INCOMPLETE_SERVICE_TOKEN: token(),
  INCOMPLETE_ASSERTION_KID: 1,
  INCOMPLETE_ASSERTION_PRIVATE_KEY_B64: key32(),

  // worker
  VAULT_WRAP_PRIVATE_KEYS_JSON: {
    active_kid: WRAP_KID,
    keys: { [WRAP_KID]: { priv_b64: privateKey, pub_b64: publicKey, valid_from: VALID_FROM, decrypt_until: null } },
  },
  ERASURE_LEDGER_ACCESS_KEY_ID: token(),
  ERASURE_LEDGER_SECRET_ACCESS_KEY: token(),
  R2_DLQ_BUCKET: 'click-dlq',
  R2_DLQ_ENDPOINT: 'https://dlq.example.invalid',
  R2_DLQ_PREFIX: 'dlq/',
  R2_DLQ_ACCESS_KEY_ID: token(),
  R2_DLQ_SECRET_ACCESS_KEY: token(),
};

// Single quotes keep the JSON values literal for Compose and for a shell.
for (const [name, value] of Object.entries(variables)) {
  process.stdout.write(`${name}='${typeof value === 'object' ? JSON.stringify(value) : value}'\n`);
}
