import {
  BARE_CUTOFF_S,
  decodeKey32,
  decodeSignedRef,
  type HmacKeyring,
  isValidRef7,
  type MintSource,
  normalizeBareRef7,
  type RefIntegrity,
  type RefParseCode,
  type RegistryStatus,
  SIGNED_CUTOFF_S,
  UNKNOWN_NEW_RATE_HOST_MIN,
  UNKNOWN_NEW_RATE_IP_MIN,
  verifySignedRef,
} from '@waggle/contracts';
import type { OriginProgramConfig } from './config';
import { canVerifyAt, unixSeconds, verificationKey } from './keys';
import type { RegistryView } from './registry-client';

// Accepts or rejects one incoming ref (V3 §3.1, §3.4). Core settles every ref again at ingest.

export interface RefContext {
  config: OriginProgramConfig;
  registry: RegistryView | null;
  originKeys: HmacKeyring | undefined;
  now: Date;
}

export interface AcceptedRef {
  accepted: true;
  /** Canonical spelling. A bare ref is uppercase with its look-alike characters mapped. */
  ref: string;
  ref7: string;
  clickId: string | null;
  isNurture: boolean;
  integrity: Exclude<RefIntegrity, 'utm_only'>;
  registryStatus: Extract<RegistryStatus, 'verified' | 'unverified'>;
  placementRefId: string | null;
}

export type RefRejectionReason = Exclude<RefParseCode, 'ok'> | 'retired' | 'snapshot_too_old';

export interface RejectedRef {
  accepted: false;
  reason: RefRejectionReason;
  registryStatus: RegistryStatus;
}

export type RefDecision = AcceptedRef | RejectedRef;

/** The canonical spelling of a well-formed ref, or null. It says nothing about authenticity. */
export function canonicalRef(raw: string): string | null {
  if (raw.includes('.')) return decodeSignedRef(raw).ok ? raw : null;
  const ref7 = normalizeBareRef7(raw);
  return ref7 !== null && isValidRef7(ref7) ? ref7 : null;
}

/** `arrivedAt` dates a bare ref, which carries no time of its own. Signed refs use their mint time. */
export function evaluateRef(raw: string, context: RefContext, arrivedAt: Date = context.now): RefDecision {
  return raw.includes('.') ? evaluateSigned(raw, context) : evaluateBare(raw, context, arrivedAt);
}

function evaluateSigned(raw: string, context: RefContext): RefDecision {
  const nowUnix = unixSeconds(context.now);
  const result = verifySignedRef(raw, {
    orgId: context.config.orgId,
    nowUnix,
    resolveKey: (mintSource, kid) => resolveKey(context, mintSource, kid, nowUnix),
  });
  if (!result.ok) {
    // Without a snapshot there are no edge keys at all, which is an outage here and not a forged ref.
    return rejected(result.code === 'unknown_kid' && context.registry === null ? 'snapshot_too_old' : result.code);
  }
  const { ref7, clickId, isNurture, mintedAtUnix, mintSource } = result;
  const integrity = mintSource === 'edge' ? 'signed_click' : 'origin_signed';
  return settle({ ref: raw, ref7, clickId, isNurture, integrity }, mintedAtUnix * 1000, SIGNED_CUTOFF_S, context);
}

/** Edge and origin keys never stand in for each other, even under the same kid (V3 §3.1). */
function resolveKey({ registry, originKeys }: RefContext, mintSource: MintSource, kid: number, nowUnix: number): Uint8Array | null {
  if (mintSource === 'origin') return verificationKey(originKeys, kid, nowUnix);
  const entry = registry?.snapshot.edge_verify_keys.find((key) => key.kid === kid && canVerifyAt(key, nowUnix));
  return entry ? decodeKey32(entry.key_b64) : null;
}

function evaluateBare(raw: string, context: RefContext, arrivedAt: Date): RefDecision {
  const ref7 = normalizeBareRef7(raw);
  if (ref7 === null) return rejected('malformed');
  if (!isValidRef7(ref7)) return rejected('bad_checksum');
  if (!context.config.allowBareFallback) return rejected('bare_ref_disabled');
  const candidate = { ref: ref7, ref7, clickId: null, isNurture: false, integrity: 'registry_bare' } as const;
  return settle(candidate, arrivedAt.getTime(), BARE_CUTOFF_S, context);
}

type Candidate = Omit<AcceptedRef, 'accepted' | 'registryStatus' | 'placementRefId'>;

/** Snapshot order of V3 §3.4: retired first, then known refs, then refs the snapshot has never seen. */
function settle(candidate: Candidate, clickedAtMs: number, unknownCutoffS: number, { registry, now }: RefContext): RefDecision {
  const retired = registry?.retired.get(candidate.ref7);
  if (retired && clickedAtMs >= Date.parse(retired.retired_at)) return rejected('retired');

  const active = registry?.active.get(candidate.ref7);
  // A click from before the retirement still counts, and its placement is no less known.
  const known = active ?? retired;
  if (known) {
    return {
      ...candidate,
      accepted: true,
      isNurture: active?.is_nurture ?? candidate.isNurture,
      registryStatus: 'verified',
      placementRefId: known.placement_ref_id,
    };
  }

  // Probably newer than the snapshot. That guess gets weaker as the snapshot ages.
  if (!registry || registry.ageSeconds(now) > unknownCutoffS) return rejected('snapshot_too_old');
  return { ...candidate, accepted: true, registryStatus: 'unverified', placementRefId: null };
}

function rejected(reason: RefRejectionReason): RejectedRef {
  return { accepted: false, reason, registryStatus: rejectedStatus(reason) };
}

function rejectedStatus(reason: RefRejectionReason): RegistryStatus {
  if (reason === 'retired' || reason === 'expired') return reason;
  // Refused by policy or for lack of a fresh snapshot: nothing is known to be wrong with the ref itself.
  return reason === 'bare_ref_disabled' || reason === 'snapshot_too_old' ? 'unverified' : 'invalid_sig';
}

const MAX_TRACKED_HOSTS = 256;

export interface UnknownRefGuard {
  allow(hostname: string, ipHash: string | null): boolean;
}

/**
 * Fixed one-minute windows for bare refs the snapshot does not know, which anyone can make up (V3 §3.4).
 * Best effort: every isolate counts on its own. Call it only for those refs.
 */
export function createUnknownRefGuard({ now }: { now: () => Date }): UnknownRefGuard {
  const hosts = new Map<string, number>();
  const ips = new Map<string, number>();
  let currentWindow = -1;

  return {
    allow(hostname, ipHash) {
      const window = Math.floor(now().getTime() / 60_000);
      if (window !== currentWindow) {
        hosts.clear();
        ips.clear();
        currentWindow = window;
      }
      const hostCount = hosts.get(hostname) ?? 0;
      const ipCount = ipHash === null ? 0 : (ips.get(ipHash) ?? 0);
      if (hostCount >= UNKNOWN_NEW_RATE_HOST_MIN || ipCount >= UNKNOWN_NEW_RATE_IP_MIN) return false;
      // The Host header is client-supplied. The cap bounds both maps, as only allowed calls add an entry.
      if (hostCount === 0 && hosts.size >= MAX_TRACKED_HOSTS) return false;
      hosts.set(hostname, hostCount + 1);
      if (ipHash !== null) ips.set(ipHash, ipCount + 1);
      return true;
    },
  };
}
