import { utf8ToBytes } from '@noble/hashes/utils.js';
import { DISABLED_MANIFEST } from '@waggle/connector-sdk';
import type { HmacKeyring, PublicKeyring, RegistrySnapshotBody, SignedRegistrySnapshot } from '@waggle/contracts';
import vectors from '../../../../infra/fixtures/golden/ref-vectors.json';
import { toBase64Url } from '../bytes';
import type { OriginProgramConfig } from '../config';

// Synthetic data. Every key is generated at runtime.

export const ORG_ID = vectors.org_id;
export const OTHER_ORG_ID = '01940000-0000-7000-8000-000000000002';
export const PROGRAM_ID = '01940000-0000-7000-8000-000000000011';
export const OTHER_PROGRAM_ID = '01940000-0000-7000-8000-000000000012';
export const PLACEMENT_ID = '01940000-0000-7000-8000-0000000000a1';

export function programConfig(overrides: Partial<OriginProgramConfig> = {}): OriginProgramConfig {
  return {
    orgId: ORG_ID,
    programId: PROGRAM_ID,
    programKey: 'spring-launch',
    identityNamespace: 'origin.example',
    manifest: { ...DISABLED_MANIFEST, required_retention_rules: [], supports_first_party_cookie: true },
    privacyMode: 'M2',
    cookieMode: 'on',
    allowBareFallback: true,
    ...overrides,
  };
}

export function randomKey(): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(32));
}

type KeyBounds = Partial<Pick<HmacKeyring['keys'][string], 'valid_from' | 'verify_until'>>;

export function keyEntry(key: Uint8Array = randomKey(), bounds: KeyBounds = {}): HmacKeyring['keys'][string] {
  return { key_b64: toBase64Url(key), valid_from: '2026-01-01T00:00:00Z', verify_until: null, ...bounds };
}

export function keyring(kid: number, key?: Uint8Array, bounds?: KeyBounds): HmacKeyring {
  return { active_kid: kid, keys: { [kid]: keyEntry(key, bounds) } };
}

/** Web Crypto on purpose: a second implementation next to the one under test. */
export async function webCryptoHmac(key: Uint8Array, message: string): Promise<Uint8Array> {
  const imported = await crypto.subtle.importKey('raw', Uint8Array.from(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', imported, utf8ToBytes(message)));
}

export function snapshotBody(overrides: Partial<RegistrySnapshotBody> = {}): RegistrySnapshotBody {
  return {
    snapshot_version: 7,
    program_key: 'spring-launch',
    org_id: ORG_ID,
    issued_at: '2026-10-01T12:00:00Z',
    signing_kid: 1,
    active: [],
    retired: [],
    edge_verify_keys: [],
    ...overrides,
  };
}

export interface SnapshotSigner {
  publicKeys: PublicKeyring;
  sign(body: RegistrySnapshotBody): Promise<SignedRegistrySnapshot>;
}

export async function createSnapshotSigner(bounds: KeyBounds = {}): Promise<SnapshotSigner> {
  const { publicKey, privateKey } = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const pub_b64 = toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', publicKey)));
  return {
    publicKeys: { active_kid: 1, keys: { '1': { pub_b64, valid_from: '2026-01-01T00:00:00Z', verify_until: null, ...bounds } } },
    async sign(body) {
      const signature = await crypto.subtle.sign('Ed25519', privateKey, utf8ToBytes(sortedJson(body)));
      return { ...body, signature: toBase64Url(new Uint8Array(signature)) };
    },
  };
}

/** RFC 8785 for the data used here (integers and ASCII keys), independent of the library under test. */
function sortedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(',')}]`;
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  const members = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${members.map(([key, member]) => `${JSON.stringify(key)}:${sortedJson(member)}`).join(',')}}`;
}
