import { z } from 'zod';
import { POOL_WEB_MAX, POOL_WORKER_MAX } from './constants';
import { ErasureLedgerAuthModeSchema, ErasureLedgerBackendSchema } from './enums';
import { decodeKey32, Iso8601Schema, Key32B64Schema, KidSchema, UuidSchema } from './primitives';

// V3 §9.5. Each runtime parses only the variables its scope column grants it.

export type EnvSource = Record<string, string | undefined>;
export type EnvRuntime = 'web' | 'worker' | 'migrator' | 'bootstrap' | 'edge' | 'origin_sdk';

/** Secrets that must never reach the web runtime (§5.1, §8.1). */
export const WORKER_ONLY_ENV_VARS = [
  'VAULT_WRAP_PRIVATE_KEYS_JSON',
  'R2_DLQ_ACCESS_KEY_ID',
  'R2_DLQ_SECRET_ACCESS_KEY',
  'ERASURE_LEDGER_ACCESS_KEY_ID',
  'ERASURE_LEDGER_SECRET_ACCESS_KEY',
] as const;

export interface EnvIssue {
  path: string;
  code: string;
}

export class EnvValidationError extends Error {
  readonly runtime: EnvRuntime;
  readonly issues: readonly EnvIssue[];

  constructor(runtime: EnvRuntime, issues: readonly EnvIssue[]) {
    super(`Invalid ${runtime} environment: ${issues.map((i) => `${i.path} (${i.code})`).join(', ')}`);
    this.name = 'EnvValidationError';
    this.runtime = runtime;
    this.issues = issues;
  }
}

// --- Keyrings

function fail(reason: string, path: PropertyKey[] = []) {
  return { message: reason, params: { reason }, path };
}

function endsAfterStart(start: string, end: string | null): boolean {
  return end === null || Date.parse(end) > Date.parse(start);
}

export const HmacKeyEntrySchema = z
  .strictObject({ key_b64: Key32B64Schema, valid_from: Iso8601Schema, verify_until: Iso8601Schema.nullable() })
  .refine((e) => endsAfterStart(e.valid_from, e.verify_until), fail('ends_before_start', ['verify_until']));

export const PublicKeyEntrySchema = z
  .strictObject({ pub_b64: Key32B64Schema, valid_from: Iso8601Schema, verify_until: Iso8601Schema.nullable() })
  .refine((e) => endsAfterStart(e.valid_from, e.verify_until), fail('ends_before_start', ['verify_until']));

export const VaultWrapKeyEntrySchema = z
  .strictObject({
    priv_b64: Key32B64Schema,
    pub_b64: Key32B64Schema,
    valid_from: Iso8601Schema,
    decrypt_until: Iso8601Schema.nullable(),
  })
  .refine((e) => endsAfterStart(e.valid_from, e.decrypt_until), fail('ends_before_start', ['decrypt_until']));

const KidKeySchema = z.string().regex(/^(?:0|[1-9]\d?|1\d\d|2[0-4]\d|25[0-5])$/);
const VersionKeySchema = z.string().regex(/^v[1-9]\d{0,8}$/);

function kidRing<Entry extends z.ZodType>(entry: Entry) {
  return z
    .strictObject({ active_kid: KidSchema, keys: z.record(KidKeySchema, entry) })
    .refine((ring) => Object.hasOwn(ring.keys, String(ring.active_kid)), fail('active_key_missing', ['active_kid']));
}

export const HmacKeyringSchema = kidRing(HmacKeyEntrySchema);
export const PublicKeyringSchema = kidRing(PublicKeyEntrySchema);
export const VaultPrivateKeyringSchema = kidRing(VaultWrapKeyEntrySchema);
export const SubjectHmacKeyringSchema = z
  .strictObject({ active_version: VersionKeySchema, keys: z.record(VersionKeySchema, HmacKeyEntrySchema) })
  .refine((ring) => Object.hasOwn(ring.keys, ring.active_version), fail('active_key_missing', ['active_version']));
export const OrgHmacKeyringsSchema = z.record(UuidSchema, HmacKeyringSchema);
export const CookieHmacKeyringsSchema = z.record(UuidSchema, z.record(UuidSchema, HmacKeyringSchema));

export type HmacKeyEntry = z.infer<typeof HmacKeyEntrySchema>;
export type HmacKeyring = z.infer<typeof HmacKeyringSchema>;
export type PublicKeyring = z.infer<typeof PublicKeyringSchema>;
export type VaultPrivateKeyring = z.infer<typeof VaultPrivateKeyringSchema>;
export type SubjectHmacKeyring = z.infer<typeof SubjectHmacKeyringSchema>;
export type OrgHmacKeyrings = z.infer<typeof OrgHmacKeyringsSchema>;
export type CookieHmacKeyrings = z.infer<typeof CookieHmacKeyringsSchema>;

// --- Scalars

const jsonText = z.string().transform((text, ctx): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    // The native SyntaxError quotes the offending input, so it is dropped here.
    ctx.addIssue({ code: 'custom', ...fail('invalid_json') });
    return z.NEVER;
  }
});

function jsonVar<Schema extends z.ZodType>(schema: Schema) {
  return jsonText.pipe(schema);
}

// Values are never trimmed: other readers of the same secret would see different bytes.
const text = z.string().regex(/\S/);
const httpUrl = z.url({ protocol: /^https?$/ });
const postgresUrl = z.string().regex(/^postgres(?:ql)?:\/\/\S+$/);
const kidText = z.string().pipe(KidKeySchema).transform(Number);

/** The frozen peak of 25 of 35 connections (§10) only holds while each pool stays at or below its cap. */
function poolMax(cap: number) {
  return z
    .string()
    .regex(/^[1-9]\d{0,3}$/)
    .transform(Number)
    .pipe(z.int().max(cap))
    .default(cap);
}

// An unset NODE_ENV counts as production so the localhost cookie fallback stays off (§3.3).
const NodeEnvSchema = z.enum(['development', 'test', 'production']).default('production');
export type NodeEnv = z.infer<typeof NodeEnvSchema>;

/** The commit of a release image. An image built without the build argument carries an empty value. */
const gitSha = z
  .union([z.string().regex(/^[0-9a-f]{7,40}$/), z.literal('')])
  .transform((sha) => sha || undefined)
  .optional();

/** Not a secret. Templates pass every variable they know, so one that is not set arrives as an empty value. */
const optionalUuid = z
  .union([UuidSchema.transform((value) => value.toLowerCase()), z.literal('')])
  .transform((value) => value || undefined)
  .optional();

const ledgerLocationShape = {
  ERASURE_LEDGER_BACKEND: ErasureLedgerBackendSchema,
  ERASURE_LEDGER_AUTH_MODE: ErasureLedgerAuthModeSchema,
  ERASURE_LEDGER_BUCKET: text.optional(),
  ERASURE_LEDGER_ENDPOINT: httpUrl.optional(),
  ERASURE_LEDGER_CONTAINER: text.optional(),
  ERASURE_LEDGER_ACCOUNT_URL: httpUrl.optional(),
};

const LEDGER_LOCATION_VARS = {
  azure_blob: ['ERASURE_LEDGER_CONTAINER', 'ERASURE_LEDGER_ACCOUNT_URL'],
  r2_s3: ['ERASURE_LEDGER_BUCKET', 'ERASURE_LEDGER_ENDPOINT'],
} as const;

type LedgerLocation = z.infer<z.ZodObject<typeof ledgerLocationShape>>;

function requireLedgerLocation(env: LedgerLocation, ctx: z.RefinementCtx): void {
  for (const name of LEDGER_LOCATION_VARS[env.ERASURE_LEDGER_BACKEND]) {
    if (env[name] === undefined) ctx.addIssue({ code: 'custom', ...fail('required_for_backend', [name]) });
  }
}

const INCOMPLETE_BINDING_VARS = ['INCOMPLETE_ALLOWED_ORG_ID', 'INCOMPLETE_ALLOWED_CONNECTION_ID'] as const;

/** Both name the one connection that may use the global /incomplete origin (§4.3). Half a binding is a mistake. */
function requireIncompleteBindingPair(env: Partial<Record<(typeof INCOMPLETE_BINDING_VARS)[number], string | undefined>>, ctx: z.RefinementCtx): void {
  // Refinements also run after a failed format check. Those variables are reported already.
  if (ctx.issues.some((issue) => (INCOMPLETE_BINDING_VARS as readonly unknown[]).includes(issue.path?.[0]))) return;
  const missing = INCOMPLETE_BINDING_VARS.filter((name) => env[name] === undefined);
  if (missing.length !== 1) return;
  ctx.addIssue({ code: 'custom', ...fail('incomplete_binding_pair_incomplete', missing) });
}

interface WrapKeyVars {
  VAULT_WRAP_PUBLIC_KEY_B64: string;
  VAULT_WRAP_PUBLIC_KID: number;
  VAULT_WRAP_PRIVATE_KEYS_JSON: VaultPrivateKeyring;
}

/**
 * The key id is stored with every secret, so it must name the key that really seals it. It may differ from
 * active_kid: during a rotation the worker holds the new key before web and worker switch to it.
 */
function requireWrapKeyInRing(env: WrapKeyVars, ctx: z.RefinementCtx): void {
  // Refinements also run after a failed format check. Those variables are reported already.
  if (ctx.issues.some((issue) => String(issue.path?.[0]).startsWith('VAULT_WRAP_'))) return;
  const { keys } = env.VAULT_WRAP_PRIVATE_KEYS_JSON;
  const kid = String(env.VAULT_WRAP_PUBLIC_KID);
  const entry = Object.hasOwn(keys, kid) ? keys[kid] : undefined;
  if (!entry) {
    ctx.addIssue({ code: 'custom', ...fail('wrap_kid_missing', ['VAULT_WRAP_PUBLIC_KID']) });
  } else if (!sameKey(entry.pub_b64, env.VAULT_WRAP_PUBLIC_KEY_B64)) {
    ctx.addIssue({ code: 'custom', ...fail('wrap_pubkey_mismatch', ['VAULT_WRAP_PUBLIC_KID']) });
  }
}

/** Compares bytes: the same key can be written in either base64 alphabet, with or without padding. */
function sameKey(a: string, b: string): boolean {
  const other = decodeKey32(b);
  return decodeKey32(a).every((byte, i) => byte === other[i]);
}

const dlqLocationShape = {
  R2_DLQ_BUCKET: text,
  R2_DLQ_ENDPOINT: httpUrl,
  R2_DLQ_PREFIX: text,
};

// --- Runtime schemas

export const WebEnvSchema = z
  .object({
    NODE_ENV: NodeEnvSchema,
    GIT_SHA: gitSha,
    DATABASE_URL: postgresUrl,
    DB_POOL_MAX: poolMax(POOL_WEB_MAX),
    BETTER_AUTH_SECRET: text,
    BETTER_AUTH_URL: httpUrl,
    GOOGLE_CLIENT_ID: text,
    GOOGLE_CLIENT_SECRET: text,
    VAULT_WRAP_PUBLIC_KEY_B64: Key32B64Schema,
    VAULT_WRAP_PUBLIC_KID: kidText,
    INGEST_HMAC_KEYS_JSON: jsonVar(HmacKeyringSchema),
    REGISTRY_SIGNING_KID: kidText,
    REGISTRY_SIGNING_PRIVATE_KEY_B64: Key32B64Schema,
    CLICK_REF_EDGE_KEYS_JSON: jsonVar(OrgHmacKeyringsSchema),
    CLICK_REF_ORIGIN_KEYS_JSON: jsonVar(OrgHmacKeyringsSchema),
    MESSAGE_HASH_KEY_B64: Key32B64Schema,
    ERASURE_LEDGER_KEYS_JSON: jsonVar(HmacKeyringSchema),
    ...ledgerLocationShape,
    EDGE_INGEST_BEARER_TOKEN: text,
    EDGE_INGEST_HMAC_SECRET: text,
    CLOUDFLARE_ACCOUNT_ID: text,
    CLOUDFLARE_API_TOKEN: text,
    CLOUDFLARE_KV_NAMESPACE_ID: text,
    INCOMPLETE_ORIGIN_URL: httpUrl,
    INCOMPLETE_ALLOWED_ORG_ID: optionalUuid,
    INCOMPLETE_ALLOWED_CONNECTION_ID: optionalUuid,
    INCOMPLETE_SERVICE_TOKEN: text,
    INCOMPLETE_ASSERTION_KID: text,
    INCOMPLETE_ASSERTION_PRIVATE_KEY_B64: Key32B64Schema,
  })
  .superRefine((env, ctx) => {
    requireLedgerLocation(env, ctx);
    requireIncompleteBindingPair(env, ctx);
  });

export const WorkerEnvSchema = z
  .object({
    NODE_ENV: NodeEnvSchema,
    GIT_SHA: gitSha,
    WORKER_DATABASE_URL: postgresUrl,
    WORKER_POOL_MAX: poolMax(POOL_WORKER_MAX),
    VAULT_WRAP_PUBLIC_KEY_B64: Key32B64Schema,
    VAULT_WRAP_PUBLIC_KID: kidText,
    VAULT_WRAP_PRIVATE_KEYS_JSON: jsonVar(VaultPrivateKeyringSchema),
    MESSAGE_HASH_KEY_B64: Key32B64Schema,
    ERASURE_LEDGER_KEYS_JSON: jsonVar(HmacKeyringSchema),
    ...ledgerLocationShape,
    ERASURE_LEDGER_ACCESS_KEY_ID: text.optional(),
    ERASURE_LEDGER_SECRET_ACCESS_KEY: text.optional(),
    ...dlqLocationShape,
    R2_DLQ_ACCESS_KEY_ID: text,
    R2_DLQ_SECRET_ACCESS_KEY: text,
  })
  .superRefine((env, ctx) => {
    requireLedgerLocation(env, ctx);
    requireWrapKeyInRing(env, ctx);
    if (env.ERASURE_LEDGER_AUTH_MODE !== 's3_keys') return;
    for (const name of ['ERASURE_LEDGER_ACCESS_KEY_ID', 'ERASURE_LEDGER_SECRET_ACCESS_KEY'] as const) {
      if (env[name] === undefined) ctx.addIssue({ code: 'custom', ...fail('required_for_s3_keys', [name]) });
    }
  });

export const MigratorEnvSchema = z.object({
  NODE_ENV: NodeEnvSchema,
  MIGRATOR_DATABASE_URL: postgresUrl,
});

export const BootstrapEnvSchema = z.object({
  NODE_ENV: NodeEnvSchema,
  MIGRATOR_DB_PASSWORD: text,
  APP_WEB_DB_PASSWORD: text,
  APP_WORKER_DB_PASSWORD: text,
});

export const EdgeEnvSchema = z.object({
  NODE_ENV: NodeEnvSchema,
  CLICK_REF_EDGE_KEYS_JSON: jsonVar(OrgHmacKeyringsSchema),
  EDGE_INGEST_BEARER_TOKEN: text,
  EDGE_INGEST_HMAC_SECRET: text,
  ...dlqLocationShape,
});

export const OriginSdkEnvSchema = z.object({
  NODE_ENV: NodeEnvSchema,
  REGISTRY_SIGNING_PUBLIC_KEYS_JSON: jsonVar(PublicKeyringSchema),
  CLICK_REF_ORIGIN_KEYS_JSON: jsonVar(OrgHmacKeyringsSchema),
  SUBJECT_HMAC_KEYS_JSON: jsonVar(SubjectHmacKeyringSchema),
  COOKIE_HMAC_KEYS_JSON: jsonVar(CookieHmacKeyringsSchema),
  INCOMPLETE_ASSERTION_PUBLIC_KEY_B64: Key32B64Schema,
});

export type WebEnv = z.infer<typeof WebEnvSchema>;
export type WorkerEnv = z.infer<typeof WorkerEnvSchema>;
export type MigratorEnv = z.infer<typeof MigratorEnvSchema>;
export type BootstrapEnv = z.infer<typeof BootstrapEnvSchema>;
export type EdgeEnv = z.infer<typeof EdgeEnvSchema>;
export type OriginSdkEnv = z.infer<typeof OriginSdkEnvSchema>;

// --- Parsers

export function parseWebEnv(source: EnvSource): WebEnv {
  const leaked = WORKER_ONLY_ENV_VARS.filter((name) => source[name] !== undefined);
  if (leaked.length > 0) {
    throw new EnvValidationError('web', leaked.map((path) => ({ path, code: 'worker_only_var_present' })));
  }
  return parseEnv('web', WebEnvSchema, source);
}

export function parseWorkerEnv(source: EnvSource): WorkerEnv {
  return parseEnv('worker', WorkerEnvSchema, source);
}

export function parseMigratorEnv(source: EnvSource): MigratorEnv {
  return parseEnv('migrator', MigratorEnvSchema, source);
}

export function parseBootstrapEnv(source: EnvSource): BootstrapEnv {
  return parseEnv('bootstrap', BootstrapEnvSchema, source);
}

export function parseEdgeEnv(source: EnvSource): EdgeEnv {
  return parseEnv('edge', EdgeEnvSchema, source);
}

export function parseOriginSdkEnv(source: EnvSource): OriginSdkEnv {
  return parseEnv('origin_sdk', OriginSdkEnvSchema, source);
}

function parseEnv<Schema extends z.ZodType>(
  runtime: EnvRuntime,
  schema: Schema,
  source: EnvSource,
): z.output<Schema> {
  const result = schema.safeParse(source);
  if (result.success) return result.data;
  // The ZodError is not attached as a cause: its messages and key lists can echo input.
  throw new EnvValidationError(runtime, result.error.issues.map(toSafeIssue));
}

const SAFE_SEGMENTS: ReadonlySet<string> = new Set([
  'active_kid',
  'active_version',
  'keys',
  'key_b64',
  'pub_b64',
  'priv_b64',
  'valid_from',
  'verify_until',
  'decrypt_until',
]);

function toSafeIssue(issue: z.core.$ZodIssue): EnvIssue {
  const [variable, ...rest] = issue.path;
  const path = [String(variable), ...rest.map(safeSegment)].join('.');
  const reason: unknown = issue.code === 'custom' ? issue.params?.['reason'] : undefined;
  return { path, code: typeof reason === 'string' ? reason : issue.code };
}

/** Record keys come from the variable's own value, so only recognisable names and short key ids are shown. */
function safeSegment(segment: PropertyKey): string {
  const name = String(segment);
  return SAFE_SEGMENTS.has(name) || /^v?\d{1,3}$/.test(name) ? name : '<key>';
}
