import { describe, expect, it } from 'vitest';
import {
  EnvValidationError,
  WORKER_ONLY_ENV_VARS,
  parseBootstrapEnv,
  parseEdgeEnv,
  parseMigratorEnv,
  parseOriginSdkEnv,
  parseWebEnv,
  parseWorkerEnv,
} from './env';
import type { EnvSource } from './env';
import { decodeKey32 } from './primitives';

const ORG = '01940000-0000-7000-8000-000000000001';
const PROGRAM = '01940000-0000-7000-8000-000000000002';

const randomKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
const base64url = (b64: string) => b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
const opaque = () => `test-${base64url(randomKey())}`;

const dates = { valid_from: '2026-01-01T00:00:00Z', verify_until: '2026-06-01T00:00:00+02:00' };
const hmacKey = () => ({ key_b64: randomKey(), ...dates });
const ring = () => ({ active_kid: 2, keys: { '1': hmacKey(), '2': { ...hmacKey(), verify_until: null } } });

const WEB_NAMES = [
  'DATABASE_URL', 'BETTER_AUTH_SECRET', 'BETTER_AUTH_URL', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET',
  'VAULT_WRAP_PUBLIC_KEY_B64', 'VAULT_WRAP_PUBLIC_KID', 'INGEST_HMAC_KEYS_JSON', 'REGISTRY_SIGNING_KID',
  'REGISTRY_SIGNING_PRIVATE_KEY_B64',
  'CLICK_REF_EDGE_KEYS_JSON', 'CLICK_REF_ORIGIN_KEYS_JSON', 'MESSAGE_HASH_KEY_B64', 'ERASURE_LEDGER_KEYS_JSON',
  'ERASURE_LEDGER_BACKEND', 'ERASURE_LEDGER_AUTH_MODE', 'ERASURE_LEDGER_CONTAINER', 'ERASURE_LEDGER_ACCOUNT_URL',
  'EDGE_INGEST_BEARER_TOKEN', 'EDGE_INGEST_HMAC_SECRET', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_KV_NAMESPACE_ID', 'INCOMPLETE_ORIGIN_URL', 'INCOMPLETE_SERVICE_TOKEN', 'INCOMPLETE_ASSERTION_KID',
  'INCOMPLETE_ASSERTION_PRIVATE_KEY_B64',
];
const WORKER_NAMES = [
  'WORKER_DATABASE_URL', 'VAULT_WRAP_PUBLIC_KEY_B64', 'VAULT_WRAP_PUBLIC_KID', 'VAULT_WRAP_PRIVATE_KEYS_JSON', 'MESSAGE_HASH_KEY_B64',
  'ERASURE_LEDGER_KEYS_JSON', 'ERASURE_LEDGER_BACKEND', 'ERASURE_LEDGER_AUTH_MODE', 'ERASURE_LEDGER_CONTAINER',
  'ERASURE_LEDGER_ACCOUNT_URL', 'R2_DLQ_BUCKET', 'R2_DLQ_ENDPOINT', 'R2_DLQ_PREFIX', 'R2_DLQ_ACCESS_KEY_ID',
  'R2_DLQ_SECRET_ACCESS_KEY',
];

const wrapKey = (pub_b64: string) => ({ priv_b64: randomKey(), pub_b64, valid_from: dates.valid_from, decrypt_until: null });

function fullEnv(): Record<string, string> {
  const wrapPublicKey = randomKey();
  return {
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://localhost:5432/waggle_test',
    WORKER_DATABASE_URL: 'postgres://localhost:5432/waggle_test',
    MIGRATOR_DATABASE_URL: 'postgres://localhost:5432/waggle_test',
    MIGRATOR_DB_PASSWORD: opaque(),
    APP_WEB_DB_PASSWORD: opaque(),
    APP_WORKER_DB_PASSWORD: opaque(),
    BETTER_AUTH_SECRET: opaque(),
    BETTER_AUTH_URL: 'http://localhost:3000',
    GOOGLE_CLIENT_ID: opaque(),
    GOOGLE_CLIENT_SECRET: opaque(),
    VAULT_WRAP_PUBLIC_KEY_B64: wrapPublicKey,
    VAULT_WRAP_PUBLIC_KID: '0',
    VAULT_WRAP_PRIVATE_KEYS_JSON: JSON.stringify({ active_kid: 0, keys: { '0': wrapKey(wrapPublicKey) } }),
    INGEST_HMAC_KEYS_JSON: JSON.stringify(ring()),
    REGISTRY_SIGNING_KID: '1',
    REGISTRY_SIGNING_PRIVATE_KEY_B64: base64url(randomKey()),
    REGISTRY_SIGNING_PUBLIC_KEYS_JSON: JSON.stringify({
      active_kid: 1,
      keys: { '1': { pub_b64: randomKey(), ...dates } },
    }),
    CLICK_REF_EDGE_KEYS_JSON: JSON.stringify({ [ORG]: ring() }),
    CLICK_REF_ORIGIN_KEYS_JSON: JSON.stringify({ [ORG]: ring() }),
    SUBJECT_HMAC_KEYS_JSON: JSON.stringify({ active_version: 'v1', keys: { v1: hmacKey() } }),
    COOKIE_HMAC_KEYS_JSON: JSON.stringify({ [ORG]: { [PROGRAM]: ring() } }),
    MESSAGE_HASH_KEY_B64: randomKey(),
    ERASURE_LEDGER_KEYS_JSON: JSON.stringify(ring()),
    ERASURE_LEDGER_BACKEND: 'azure_blob',
    ERASURE_LEDGER_AUTH_MODE: 'managed_identity',
    ERASURE_LEDGER_CONTAINER: 'ledger',
    ERASURE_LEDGER_ACCOUNT_URL: 'https://ledger.example.invalid',
    EDGE_INGEST_BEARER_TOKEN: opaque(),
    EDGE_INGEST_HMAC_SECRET: opaque(),
    CLOUDFLARE_ACCOUNT_ID: opaque(),
    CLOUDFLARE_API_TOKEN: opaque(),
    CLOUDFLARE_KV_NAMESPACE_ID: opaque(),
    R2_DLQ_BUCKET: 'dlq',
    R2_DLQ_ENDPOINT: 'https://r2.example.invalid',
    R2_DLQ_PREFIX: 'dlq/',
    R2_DLQ_ACCESS_KEY_ID: opaque(),
    R2_DLQ_SECRET_ACCESS_KEY: opaque(),
    INCOMPLETE_ORIGIN_URL: 'https://origin.example.invalid',
    INCOMPLETE_SERVICE_TOKEN: opaque(),
    INCOMPLETE_ASSERTION_KID: 'assertion-1',
    INCOMPLETE_ASSERTION_PRIVATE_KEY_B64: randomKey(),
    INCOMPLETE_ASSERTION_PUBLIC_KEY_B64: randomKey(),
  };
}

function webSource(overrides: EnvSource = {}): EnvSource {
  const workerOnly = new Set<string>(WORKER_ONLY_ENV_VARS);
  return { ...Object.fromEntries(Object.entries(fullEnv()).filter(([name]) => !workerOnly.has(name))), ...overrides };
}

function errorFrom(run: () => unknown): EnvValidationError {
  try {
    run();
  } catch (error) {
    if (error instanceof EnvValidationError) return error;
    throw error;
  }
  throw new Error('expected EnvValidationError');
}
const issuesFrom = (run: () => unknown) => errorFrom(run).issues.map((issue) => `${issue.path}:${issue.code}`);

const parsers = [
  ['web', parseWebEnv, webSource, WEB_NAMES],
  ['worker', parseWorkerEnv, fullEnv, WORKER_NAMES],
  ['migrator', parseMigratorEnv, fullEnv, ['MIGRATOR_DATABASE_URL']],
  ['bootstrap', parseBootstrapEnv, fullEnv, ['MIGRATOR_DB_PASSWORD', 'APP_WEB_DB_PASSWORD', 'APP_WORKER_DB_PASSWORD']],
  [
    'edge',
    parseEdgeEnv,
    fullEnv,
    ['CLICK_REF_EDGE_KEYS_JSON', 'EDGE_INGEST_BEARER_TOKEN', 'EDGE_INGEST_HMAC_SECRET', 'R2_DLQ_BUCKET', 'R2_DLQ_ENDPOINT', 'R2_DLQ_PREFIX'],
  ],
  [
    'origin_sdk',
    parseOriginSdkEnv,
    fullEnv,
    ['REGISTRY_SIGNING_PUBLIC_KEYS_JSON', 'CLICK_REF_ORIGIN_KEYS_JSON', 'SUBJECT_HMAC_KEYS_JSON', 'COOKIE_HMAC_KEYS_JSON', 'INCOMPLETE_ASSERTION_PUBLIC_KEY_B64'],
  ],
] as const;

describe.each(parsers)('%s environment', (_runtime, parse, source, names) => {
  it('returns exactly the variables in its scope', () => {
    const optional = ['NODE_ENV', 'DB_POOL_MAX', 'WORKER_POOL_MAX'];
    const parsed = Object.keys(parse(source())).filter((name) => !optional.includes(name));
    expect(parsed.sort()).toEqual([...names].sort());
  });

  it('names every missing variable', () => {
    for (const name of names) {
      const issues = errorFrom(() => parse({ ...source(), [name]: undefined })).issues;
      expect(issues.map((issue) => issue.path)).toContain(name);
    }
  });

  it('never repeats a value in the error', () => {
    const canary = `canary${base64url(randomKey())}`;
    const quoted = JSON.stringify(canary);
    const payloads = [
      canary,
      quoted,
      `{${quoted}: ${quoted}}`,
      `{${quoted}`,
      `{"active_kid": ${quoted}, "active_version": ${quoted}, "keys": {${quoted}: {"key_b64": ${quoted}}}}`,
      `{"active_kid": 1, "keys": {"1": {"key_b64": ${quoted}, "pub_b64": ${quoted}, "valid_from": ${quoted}, ${quoted}: 1}}}`,
      `{"${ORG}": {"active_kid": 1, "keys": {"1": {"key_b64": ${quoted}, ${quoted}: 1}}, ${quoted}: 1}}`,
      `{"${ORG}": {${quoted}: {"active_kid": 1, "keys": {${quoted}: 1}}}}`,
    ];
    let failures = 0;
    for (const name of names) {
      for (const payload of payloads) {
        try {
          parse({ ...source(), [name]: payload });
        } catch (error) {
          failures += 1;
          expect(error).toBeInstanceOf(EnvValidationError);
          if (!(error instanceof EnvValidationError)) return;
          expect(`${String(error)} ${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`).not.toContain(canary);
          expect(error.message).not.toContain(ORG);
        }
      }
    }
    const structured = names.filter((name) => /_JSON$|_B64$|_URL$|_ENDPOINT$/.test(name));
    expect(failures).toBeGreaterThanOrEqual(structured.length * payloads.length);
  });
});

describe('web isolation from worker secrets', () => {
  it.each(WORKER_ONLY_ENV_VARS)('refuses to start when %s is present', (name) => {
    const canary = opaque();
    const error = errorFrom(() => parseWebEnv(webSource({ [name]: canary })));
    expect(error.issues).toEqual([{ path: name, code: 'worker_only_var_present' }]);
    expect(error.message).not.toContain(canary);
    expect(errorFrom(() => parseWebEnv(webSource({ [name]: '' }))).issues).toHaveLength(1);
  });
});

describe('defaults and conditional variables', () => {
  it('defaults pools to their caps and refuses to exceed them', () => {
    expect(parseWebEnv(webSource()).DB_POOL_MAX).toBe(6);
    expect(parseWorkerEnv(fullEnv()).WORKER_POOL_MAX).toBe(4);
    expect(parseWebEnv(webSource({ DB_POOL_MAX: '1' })).DB_POOL_MAX).toBe(1);
    expect(issuesFrom(() => parseWebEnv(webSource({ DB_POOL_MAX: '7' })))).toEqual(['DB_POOL_MAX:too_big']);
  });

  it('treats an unset NODE_ENV as production', () => {
    expect(parseMigratorEnv({ ...fullEnv(), NODE_ENV: undefined }).NODE_ENV).toBe('production');
  });

  describe.each([
    ['web', (GIT_SHA?: string) => parseWebEnv(webSource({ GIT_SHA }))],
    ['worker', (GIT_SHA?: string) => parseWorkerEnv({ ...fullEnv(), GIT_SHA })],
  ] as const)('GIT_SHA in %s', (_runtime, parse) => {
    it('is a short or full lowercase commit id', () => {
      for (const sha of ['0a1b2c3', '0a1b2c3d'.repeat(5)]) expect(parse(sha).GIT_SHA).toBe(sha);
    });

    it('may be missing, and an image built without it has an empty one', () => {
      expect(parse(undefined).GIT_SHA).toBeUndefined();
      expect(parse('').GIT_SHA).toBeUndefined();
    });

    it('refuses anything else', () => {
      for (const sha of ['0A1B2C3', 'unknown', '0a1b2c', '0a1b2c3d'.repeat(5) + '0', ' ', ' 0a1b2c3', '0a1b2c3\n', 'main']) {
        const issues = errorFrom(() => parse(sha)).issues;
        expect(issues.map(({ path }) => path), JSON.stringify(sha)).toEqual(['GIT_SHA']);
      }
    });
  });

  it('requires ledger credentials only for s3_keys', () => {
    const s3 = { ...fullEnv(), ERASURE_LEDGER_AUTH_MODE: 's3_keys' };
    expect(issuesFrom(() => parseWorkerEnv(s3))).toEqual([
      'ERASURE_LEDGER_ACCESS_KEY_ID:required_for_s3_keys',
      'ERASURE_LEDGER_SECRET_ACCESS_KEY:required_for_s3_keys',
    ]);
    expect(() =>
      parseWorkerEnv({ ...s3, ERASURE_LEDGER_ACCESS_KEY_ID: opaque(), ERASURE_LEDGER_SECRET_ACCESS_KEY: opaque() }),
    ).not.toThrow();
  });

  it('requires the location variables of the selected ledger backend', () => {
    expect(issuesFrom(() => parseWorkerEnv({ ...fullEnv(), ERASURE_LEDGER_BACKEND: 'r2_s3' }))).toEqual([
      'ERASURE_LEDGER_BUCKET:required_for_backend',
      'ERASURE_LEDGER_ENDPOINT:required_for_backend',
    ]);
  });
});

describe('the binding of the /incomplete origin', () => {
  const ORG_VAR = 'INCOMPLETE_ALLOWED_ORG_ID';
  const CONNECTION_VAR = 'INCOMPLETE_ALLOWED_CONNECTION_ID';
  const CONNECTION = '01940000-0000-7abc-8def-00000000000f'; // with letters, which have a case
  const web = (org?: string, connection?: string) => parseWebEnv(webSource({ [ORG_VAR]: org, [CONNECTION_VAR]: connection }));
  const bound = (env: ReturnType<typeof web>) => [env.INCOMPLETE_ALLOWED_ORG_ID, env.INCOMPLETE_ALLOWED_CONNECTION_ID];

  it('may be missing or empty, and then names nobody', () => {
    expect(bound(parseWebEnv(webSource()))).toEqual([undefined, undefined]);
    for (const [org, connection] of [['', ''], ['', undefined], [undefined, '']]) expect(bound(web(org, connection))).toEqual([undefined, undefined]);
  });

  it('is a pair of UUIDs in lower case', () => {
    expect(bound(web(ORG, CONNECTION))).toEqual([ORG, CONNECTION]);
    expect(bound(web(CONNECTION.toUpperCase(), CONNECTION.toUpperCase()))).toEqual([CONNECTION, CONNECTION]);
  });

  it('refuses one without the other, and names the missing one', () => {
    for (const unset of [undefined, '']) {
      expect(issuesFrom(() => web(ORG, unset))).toEqual([`${CONNECTION_VAR}:incomplete_binding_pair_incomplete`]);
      expect(issuesFrom(() => web(unset, CONNECTION))).toEqual([`${ORG_VAR}:incomplete_binding_pair_incomplete`]);
    }
  });

  it('refuses anything else once, without repeating it', () => {
    for (const value of ['   ', ` ${ORG}`, `${ORG}\n`, 'none', 'null', `{${ORG}}`]) {
      for (const other of [CONNECTION, undefined]) {
        const error = errorFrom(() => web(value, other));
        expect(error.issues, JSON.stringify(value)).toEqual([{ path: ORG_VAR, code: 'invalid_union' }]);
        expect(error.message).not.toContain(ORG);
        expect(issuesFrom(() => web(other, value))).toEqual([`${CONNECTION_VAR}:invalid_union`]);
      }
    }
  });

  it('belongs to web alone and is not a secret of the worker', () => {
    const set = { ...fullEnv(), [ORG_VAR]: ORG, [CONNECTION_VAR]: CONNECTION };
    for (const parse of [parseWorkerEnv, parseEdgeEnv, parseOriginSdkEnv]) expect(Object.keys(parse(set))).not.toContain(ORG_VAR);
    expect(WORKER_ONLY_ENV_VARS).not.toContain(ORG_VAR);
    expect(WORKER_ONLY_ENV_VARS).not.toContain(CONNECTION_VAR);
  });
});

describe('vault wrap key id', () => {
  const [oldKey, newKey] = [randomKey(), randomKey()];
  const keys = { '1': wrapKey(oldKey), '2': wrapKey(newKey) };
  const worker = (kid: string, publicKey: string, ring: object = { active_kid: 1, keys }) =>
    parseWorkerEnv({
      ...fullEnv(), VAULT_WRAP_PUBLIC_KID: kid, VAULT_WRAP_PUBLIC_KEY_B64: publicKey, VAULT_WRAP_PRIVATE_KEYS_JSON: JSON.stringify(ring),
    });

  it('is a decimal integer from 0 to 255 in both runtimes', () => {
    for (const kid of ['0', '255']) {
      expect(parseWebEnv(webSource({ VAULT_WRAP_PUBLIC_KID: kid })).VAULT_WRAP_PUBLIC_KID).toBe(Number(kid));
      expect(worker(kid, oldKey, { active_kid: Number(kid), keys: { [kid]: wrapKey(oldKey) } }).VAULT_WRAP_PUBLIC_KID).toBe(Number(kid));
    }
    for (const kid of ['', '01', '-1', '256', '1.5', '1e1', ' 1', 'v1']) {
      const issue = ['VAULT_WRAP_PUBLIC_KID:invalid_format'];
      expect(issuesFrom(() => parseWebEnv(webSource({ VAULT_WRAP_PUBLIC_KID: kid }))), kid).toEqual(issue);
      expect(issuesFrom(() => worker(kid, oldKey)), kid).toEqual(issue);
    }
  });

  it('must exist in the worker keyring', () => {
    expect(issuesFrom(() => worker('3', oldKey))).toEqual(['VAULT_WRAP_PUBLIC_KID:wrap_kid_missing']);
  });

  it('must name the key the public key belongs to', () => {
    expect(issuesFrom(() => worker('2', oldKey))).toEqual(['VAULT_WRAP_PUBLIC_KID:wrap_pubkey_mismatch']);
  });

  it('compares key bytes, not their spelling', () => {
    for (const spelling of [oldKey, oldKey.replace('=', ''), base64url(oldKey)]) expect(() => worker('1', spelling)).not.toThrow();
  });

  it('may differ from active_kid, so that a rotation can be staged', () => {
    expect(worker('2', newKey, { active_kid: 1, keys }).VAULT_WRAP_PUBLIC_KID).toBe(2);
    expect(worker('1', oldKey, { active_kid: 2, keys }).VAULT_WRAP_PUBLIC_KID).toBe(1);
  });

  it('adds no second issue when one of the three variables is malformed', () => {
    expect(issuesFrom(() => worker('1', 'short'))).toEqual(['VAULT_WRAP_PUBLIC_KEY_B64:invalid_format']);
    const broken = { active_kid: 1, keys: { '1': { ...wrapKey(oldKey), pub_b64: 'short' } } };
    expect(issuesFrom(() => worker('1', oldKey, broken))).toEqual(['VAULT_WRAP_PRIVATE_KEYS_JSON.keys.1.pub_b64:invalid_format']);
  });
});

describe('keyrings', () => {
  const ingest = (value: unknown) => () => parseWebEnv(webSource({ INGEST_HMAC_KEYS_JSON: JSON.stringify(value) }));

  it('accepts base64 and base64url, and decodes both to 32 bytes', () => {
    const key = randomKey();
    for (const key_b64 of [key, key.replace('=', ''), base64url(key)]) {
      expect(ingest({ active_kid: 1, keys: { '1': { ...hmacKey(), key_b64 } } })).not.toThrow();
      expect(decodeKey32(key_b64)).toHaveLength(32);
    }
  });

  it('reports the failing path and a stable code', () => {
    const path = 'INGEST_HMAC_KEYS_JSON';
    expect(issuesFrom(ingest({ active_kid: 3, keys: { '1': hmacKey() } }))).toEqual([`${path}.active_kid:active_key_missing`]);
    expect(issuesFrom(ingest({ active_kid: 1, keys: { '1': { ...hmacKey(), key_b64: btoa('short') } } }))).toEqual([
      `${path}.keys.1.key_b64:invalid_format`,
    ]);
    expect(issuesFrom(ingest({ active_kid: 1, keys: { '1': { ...hmacKey(), verify_until: dates.valid_from } } }))).toEqual([
      `${path}.keys.1.verify_until:ends_before_start`,
    ]);
    expect(issuesFrom(ingest({ active_kid: 1, keys: { '1': { ...hmacKey(), valid_from: '2026-01-01T00:00:00' } } }))).toEqual([
      `${path}.keys.1.valid_from:invalid_format`,
    ]);
    expect(issuesFrom(() => parseWebEnv(webSource({ INGEST_HMAC_KEYS_JSON: '{' })))).toEqual([`${path}:invalid_json`]);
  });

  it('limits kids to 0..255', () => {
    expect(ingest({ active_kid: 255, keys: { '255': hmacKey() } })).not.toThrow();
    for (const kid of ['256', '01', '-1', 'v1']) {
      expect(ingest({ active_kid: 1, keys: { '1': hmacKey(), [kid]: hmacKey() } })).toThrow(EnvValidationError);
    }
  });

  it('uses string versions for the subject ring', () => {
    const subject = (value: unknown) => () =>
      parseOriginSdkEnv({ ...fullEnv(), SUBJECT_HMAC_KEYS_JSON: JSON.stringify(value) });
    expect(subject({ active_version: 'v2', keys: { v1: hmacKey(), v2: hmacKey() } })).not.toThrow();
    expect(subject({ active_version: 1, keys: { v1: hmacKey() } })).toThrow(EnvValidationError);
    expect(issuesFrom(subject({ active_version: 'v2', keys: { v1: hmacKey() } }))).toEqual([
      'SUBJECT_HMAC_KEYS_JSON.active_version:active_key_missing',
    ]);
  });
});
