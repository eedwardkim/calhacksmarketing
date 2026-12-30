import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { decodeKey32, IdentityNamespaceSchema, type SubjectHmacKeyring } from '@waggle/contracts';

// Pseudonymous subject ids of V3 §4.1. The key never leaves the origin, so Waggle cannot reverse an id.

export interface DerivedSubjectId {
  externalSubjectId: string;
  hmacKeyVersion: number;
}

export function deriveExternalSubjectId(
  ring: SubjectHmacKeyring,
  identityNamespace: string,
  originUserId: string,
  version: string = ring.active_version,
): DerivedSubjectId {
  if (!IdentityNamespaceSchema.safeParse(identityNamespace).success) throw new RangeError('invalid identity namespace');
  // An address is guessable and changes over time, so it must never be the input. The value is not echoed.
  if (originUserId === '' || originUserId.includes('@')) {
    throw new RangeError('originUserId must be an opaque, non-empty id and never an email address');
  }
  const entry = Object.hasOwn(ring.keys, version) ? ring.keys[version] : undefined;
  if (!entry) throw new RangeError('unknown subject key version');

  const message = utf8ToBytes(`waggle.subject.v1\0${identityNamespace}\0${originUserId}`);
  const digest = bytesToHex(hmac(sha256, decodeKey32(entry.key_b64), message));
  return { externalSubjectId: `${version}_${digest}`, hmacKeyVersion: Number(version.slice(1)) };
}

/**
 * The ids under every key of the ring, newest version first. Erasure and opt-out must reach what was sent
 * before a key rotation, so expired keys count too.
 */
export function allExternalSubjectIds(ring: SubjectHmacKeyring, identityNamespace: string, originUserId: string): DerivedSubjectId[] {
  return Object.keys(ring.keys)
    .map((version) => deriveExternalSubjectId(ring, identityNamespace, originUserId, version))
    .sort((a, b) => b.hmacKeyVersion - a.hmacKeyVersion);
}
