import { ed25519 } from '@noble/curves/ed25519.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import {
  BARE_CUTOFF_S,
  decodeKey32,
  type PublicKeyring,
  type RegistryActiveRef,
  type RegistryRetiredRef,
  SIGNED_CUTOFF_S,
  type SignedRegistrySnapshot,
  SignedRegistrySnapshotSchema,
  SNAPSHOT_WARN_STALE_S,
} from '@waggle/contracts';
import canonicalize from 'canonicalize';
import { fromBase64Url } from './bytes';
import type { OriginProgramConfig } from './config';
import { unixSeconds, verificationEntry } from './keys';

// Signed registry snapshot of V3 §3.5: which refs are active or retired, and the edge verification keys.

const REFRESH_TIMEOUT_MS = 10_000;

export type RegistrySnapshotErrorCode = 'invalid_schema' | 'wrong_org' | 'wrong_program' | 'unknown_signing_key' | 'bad_signature';

export class RegistrySnapshotError extends Error {
  override name = 'RegistrySnapshotError';
  readonly code: RegistrySnapshotErrorCode;

  constructor(code: RegistrySnapshotErrorCode) {
    super(`registry snapshot rejected: ${code}`);
    this.code = code;
  }
}

export interface SnapshotExpectation {
  orgId: string;
  programKey: string;
  publicKeys: PublicKeyring;
  now: Date;
}

export function verifyRegistrySnapshot(input: unknown, expect: SnapshotExpectation): SignedRegistrySnapshot {
  const parsed = SignedRegistrySnapshotSchema.safeParse(input);
  if (!parsed.success) throw new RegistrySnapshotError('invalid_schema');
  const { signature, ...body } = parsed.data;
  // A valid signature is not enough: one signer serves every tenant and program.
  if (body.org_id.toLowerCase() !== expect.orgId.toLowerCase()) throw new RegistrySnapshotError('wrong_org');
  if (body.program_key !== expect.programKey) throw new RegistrySnapshotError('wrong_program');

  const signer = verificationEntry(expect.publicKeys, body.signing_kid, unixSeconds(expect.now));
  if (!signer) throw new RegistrySnapshotError('unknown_signing_key');
  const signatureBytes = decodeSignature(signature);
  const message = utf8ToBytes(canonicalize(body) ?? '');
  // zip215 off: strict RFC 8032 point decoding, like every other Ed25519 verifier.
  if (!signatureBytes || !ed25519.verify(signatureBytes, message, decodeKey32(signer.pub_b64), { zip215: false })) {
    throw new RegistrySnapshotError('bad_signature');
  }
  return parsed.data;
}

/** The contract allows either base64 alphabet, with or without padding. */
function decodeSignature(signature: string): Uint8Array | null {
  return fromBase64Url(signature.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
}

export interface RegistryView {
  snapshot: SignedRegistrySnapshot;
  /** Keyed by the canonical uppercase ref7. */
  active: ReadonlyMap<string, RegistryActiveRef>;
  retired: ReadonlyMap<string, RegistryRetiredRef>;
  ageSeconds(now: Date): number;
}

/** `confirmedAt` is the last moment core is known to have stood behind this snapshot. */
export function createRegistryView(snapshot: SignedRegistrySnapshot, confirmedAt: Date): RegistryView {
  return {
    snapshot,
    active: new Map(snapshot.active.map((entry) => [entry.ref_code, entry])),
    retired: new Map(snapshot.retired.map((entry) => [entry.ref_code, entry])),
    ageSeconds: ageSince(confirmedAt),
  };
}

function ageSince(confirmedAt: Date): RegistryView['ageSeconds'] {
  return (now) => (now.getTime() - confirmedAt.getTime()) / 1000;
}

export type RegistryWarning = 'stale_snapshot' | 'bare_cutoff' | 'signed_cutoff' | 'refresh_failed';
export type RegistryRefreshResult = 'updated' | 'not_modified' | 'failed';

export interface RegistryClientDeps {
  baseUrl: string;
  /** A registry-scoped API key. */
  apiKey: string;
  config: Pick<OriginProgramConfig, 'orgId' | 'programKey'>;
  publicKeys: PublicKeyring;
  fetch: typeof fetch;
  now: () => Date;
  /** signed_cutoff is critical: signed refs that are missing from the snapshot are being refused (V3 §3.4). */
  onWarning?: (warning: RegistryWarning) => void;
}

export interface RegistryClient {
  /** Call it on a timer, never from a request: /r/ and the landing make no outbound call (V3 §3.2). */
  refresh(): Promise<RegistryRefreshResult>;
  current(): RegistryView | null;
}

export function createRegistryClient(deps: RegistryClientDeps): RegistryClient {
  // Destructured because the platform's fetch throws when it is called as a method of another object.
  const { fetch, now, config, publicKeys, onWarning } = deps;
  const url = `${deps.baseUrl.replace(/\/+$/, '')}/v1/registry/${encodeURIComponent(config.programKey)}`;
  let view: RegistryView | null = null;
  let etag: string | null = null;
  let inFlight: Promise<RegistryRefreshResult> | null = null;

  async function load(): Promise<RegistryRefreshResult> {
    const headers = new Headers({ Accept: 'application/json', Authorization: `Bearer ${deps.apiKey}` });
    if (view && etag !== null) headers.set('If-None-Match', etag);
    try {
      const response = await fetch(url, {
        headers,
        cache: 'no-store', // a copy from a framework cache would hide a retirement
        redirect: 'error', // the bearer key goes to this host only
        signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
      });
      const confirmedAt = now();
      if (response.status === 304 && view) {
        view = { ...view, ageSeconds: ageSince(confirmedAt) };
        return 'not_modified';
      }
      if (response.status !== 200) return 'failed';
      const snapshot = verifyRegistrySnapshot(await response.json(), { ...config, publicKeys, now: confirmedAt });
      // An older snapshot is validly signed too. Accepting one would bring retired refs back.
      if (view && snapshot.snapshot_version < view.snapshot.snapshot_version) return 'failed';
      // A core clock that runs ahead must not postpone the cutoffs.
      view = createRegistryView(snapshot, new Date(Math.min(Date.parse(snapshot.issued_at), confirmedAt.getTime())));
      etag = response.headers.get('ETag');
      return 'updated';
    } catch {
      return 'failed'; // the last good snapshot stays in place and keeps ageing
    }
  }

  async function refresh(): Promise<RegistryRefreshResult> {
    const result = await load();
    if (result === 'failed') onWarning?.('refresh_failed');
    const staleness = stalenessOf(view, now());
    if (staleness) onWarning?.(staleness);
    return result;
  }

  return {
    // Overlapping calls share one request, so a slow 304 cannot confirm a snapshot it was not asked about.
    refresh: () => (inFlight ??= refresh().finally(() => { inFlight = null; })),
    current: () => view,
  };
}

function stalenessOf(view: RegistryView | null, now: Date): RegistryWarning | null {
  const age = view?.ageSeconds(now) ?? Number.POSITIVE_INFINITY;
  if (age > SIGNED_CUTOFF_S) return 'signed_cutoff';
  if (age > BARE_CUTOFF_S) return 'bare_cutoff';
  return age > SNAPSHOT_WARN_STALE_S ? 'stale_snapshot' : null;
}
