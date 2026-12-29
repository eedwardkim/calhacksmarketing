import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import {
  API_KEY_RAND_LEN, type ApiKeyScope, type ApiKeyScopeCode, decodeKey32, type HmacKeyring, SIGNING_SECRET_ENC_BYTES,
} from '@waggle/contracts';
import type { Database } from '@waggle/db';
import { type Kysely, sql } from 'kysely';

// Bearer tokens and request-signing secrets of V3 §4.1.

const SCOPE_CODES = { ingest: 'in', query: 'qy', mcp: 'mc', registry: 'rg' } as const satisfies Record<ApiKeyScope, ApiKeyScopeCode>;
const LOWER_ALNUM = '0123456789abcdefghijklmnopqrstuvwxyz';
const BASE62 = `${LOWER_ALNUM}ABCDEFGHIJKLMNOPQRSTUVWXYZ`;
const TOKEN = /^wgk_(in|qy|mc|rg)_([0-9a-z]{8})_([0-9A-Za-z]{32})$/;

export interface MintedToken {
  /** Shown to the caller once and never stored. */
  token: string;
  keyPrefix: string;
  keyHash: string;
  lastFour: string;
}

export function mintApiKeyToken(scope: ApiKeyScope): MintedToken {
  const keyPrefix = randomString(LOWER_ALNUM, 8);
  const token = `wgk_${SCOPE_CODES[scope]}_${keyPrefix}_${randomString(BASE62, API_KEY_RAND_LEN)}`;
  return { token, keyPrefix, keyHash: hashApiKeyToken(token), lastFour: token.slice(-4) };
}

/** randomInt is uniform; a byte taken modulo 62 would favour the first characters. */
function randomString(alphabet: string, length: number): string {
  return Array.from({ length }, () => alphabet[randomInt(alphabet.length)]).join('');
}

export function hashApiKeyToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export interface ResolvedApiKey {
  orgId: string;
  apiKeyId: string;
  keyPrefix: string;
  scope: ApiKeyScope;
  programId: string | null;
  connectorId: string | null;
  signingSecretEnc: Uint8Array | null;
}

export type ApiKeyVerification = { ok: true; key: ResolvedApiKey } | { ok: false; reason: 'unauthorized' | 'forbidden_scope' };

/**
 * Looks a bearer token up before any tenant context exists. resolve_api_key() returns nothing for an
 * unknown key or a suspended organization, and the caller cannot tell the two apart.
 */
export async function verifyApiKey(
  db: Kysely<Database>,
  token: string,
  requiredScope: ApiKeyScope,
  now: Date = new Date(),
): Promise<ApiKeyVerification> {
  const unauthorized = { ok: false, reason: 'unauthorized' } as const;
  const keyPrefix = TOKEN.exec(token)?.[2];
  if (keyPrefix === undefined) return unauthorized;
  const keyHash = hashApiKeyToken(token);
  const { rows } = await sql<{
    org_id: string; api_key_id: string; key_hash: string; scope: ApiKeyScope; program_id: string | null; connector_id: string | null;
    signing_secret_enc: Uint8Array | null; expires_at: Date | null; revoked_at: Date | null;
  }>`select * from public.resolve_api_key(${keyPrefix}, ${keyHash})`.execute(db);
  const row = rows[0];
  // The SQL comparison is not constant-time, so its result is confirmed by one that is.
  if (!row || !equalHex(row.key_hash, keyHash)) return unauthorized;
  if (row.revoked_at !== null || (row.expires_at !== null && row.expires_at <= now)) return unauthorized;
  if (row.scope !== requiredScope) return { ok: false, reason: 'forbidden_scope' };
  return {
    ok: true,
    key: {
      orgId: row.org_id, apiKeyId: row.api_key_id, keyPrefix, scope: row.scope,
      programId: row.program_id, connectorId: row.connector_id, signingSecretEnc: row.signing_secret_enc,
    },
  };
}

function equalHex(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

// --- Signing secret at rest: 0x01 || kid(1) || nonce(12) || ciphertext(32) || tag(16)

const VERSION = 0x01;
const NONCE_END = 14;
const TAG_BYTES = 16;

export interface SigningSecretBinding {
  orgId: string;
  apiKeyId: string;
  keyPrefix: string;
}

export class SigningSecretError extends Error {
  override name = 'SigningSecretError';
}

/** Binds the ciphertext to its row, so a blob copied to another key or tenant does not open. */
function additionalData({ orgId, apiKeyId, keyPrefix }: SigningSecretBinding): Buffer {
  return Buffer.from(`waggle.api_key_hmac.v1|${orgId.toLowerCase()}|${apiKeyId.toLowerCase()}|${keyPrefix}`, 'utf8');
}

function keyFor(keyring: HmacKeyring, kid: number, now: Date, purpose: 'seal' | 'open'): Uint8Array {
  const entry = keyring.keys[String(kid)];
  const expired = entry?.verify_until != null && Date.parse(entry.verify_until) <= now.getTime();
  const notYetValid = purpose === 'seal' && entry !== undefined && Date.parse(entry.valid_from) > now.getTime();
  if (!entry || expired || notYetValid) throw new SigningSecretError('no usable key for the signing secret');
  return decodeKey32(entry.key_b64);
}

export function sealSigningSecret(keyring: HmacKeyring, binding: SigningSecretBinding, secret: Uint8Array, now: Date = new Date()): Uint8Array {
  if (secret.length !== 32) throw new SigningSecretError('a signing secret has exactly 32 bytes');
  const kid = keyring.active_kid;
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFor(keyring, kid, now, 'seal'), nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(additionalData(binding));
  return Buffer.concat([Buffer.of(VERSION, kid), nonce, cipher.update(secret), cipher.final(), cipher.getAuthTag()]);
}

/** For the ingest route, which verifies X-Signature with the result. */
export function openSigningSecret(keyring: HmacKeyring, binding: SigningSecretBinding, sealed: Uint8Array, now: Date = new Date()): Uint8Array {
  if (sealed.length !== SIGNING_SECRET_ENC_BYTES || sealed[0] !== VERSION) throw new SigningSecretError('malformed signing secret');
  const key = keyFor(keyring, sealed[1] as number, now, 'open');
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(2, NONCE_END), { authTagLength: TAG_BYTES });
  decipher.setAAD(additionalData(binding));
  decipher.setAuthTag(sealed.subarray(-TAG_BYTES));
  try {
    return Buffer.concat([decipher.update(sealed.subarray(NONCE_END, -TAG_BYTES)), decipher.final()]);
  } catch {
    throw new SigningSecretError('signing secret failed authentication');
  }
}
