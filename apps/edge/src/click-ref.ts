import { EdgeEnvSchema, type HmacKeyring } from '@waggle/contracts/env';
import { decodeKey32 } from '@waggle/contracts/primitives';
import { encodeSignedRef, generateClickId, verifySignedRef } from '@waggle/contracts/ref-codec';

export interface MintedRef {
  ref: string;
  clickId: string;
}

let cached: { text: string; rings: ReadonlyMap<string, HmacKeyring> } | undefined;

/** Parsed once per isolate and secret. Key rings are looked up per organization and never shared (V3 §3.1). */
function keyringOf(secret: string, orgId: string): HmacKeyring | undefined {
  if (cached?.text !== secret) {
    const parsed = EdgeEnvSchema.shape.CLICK_REF_EDGE_KEYS_JSON.safeParse(secret);
    if (!parsed.success) console.error('[edge] CLICK_REF_EDGE_KEYS_JSON is not valid');
    cached = { text: secret, rings: new Map(Object.entries(parsed.data ?? {}).map(([id, ring]) => [id.toLowerCase(), ring])) };
  }
  return cached.rings.get(orgId.toLowerCase());
}

function usableKey(ring: HmacKeyring | undefined, kid: number, nowMs: number): Uint8Array | null {
  const entry = ring?.keys[String(kid)];
  if (!entry || Date.parse(entry.valid_from) > nowMs) return null;
  if (entry.verify_until !== null && nowMs >= Date.parse(entry.verify_until)) return null;
  return decodeKey32(entry.key_b64);
}

/** A 0x11 ref under the organization's active edge key, or null when it has none that is valid now. */
export function mintClickRef(secret: string, click: { orgId: string; ref7: string; isNurture: boolean; nowMs: number }): MintedRef | null {
  const ring = keyringOf(secret, click.orgId);
  const key = ring && usableKey(ring, ring.active_kid, click.nowMs);
  if (!ring || !key) return null;
  const clickId = generateClickId();
  const ref = encodeSignedRef({
    orgId: click.orgId, ref7: click.ref7, mintSource: 'edge', kid: ring.active_kid, key, tsUnix: Math.floor(click.nowMs / 1000), isNurture: click.isNurture, clickId,
  });
  return { ref, clickId };
}

/** Whether this organization's edge really minted `ref` and it has not expired. */
export function isOwnEdgeRef(secret: string, ref: string, orgId: string, nowMs: number): boolean {
  const ring = keyringOf(secret, orgId);
  return verifySignedRef(ref, {
    orgId, nowUnix: Math.floor(nowMs / 1000), expectedMintSource: 'edge', resolveKey: (_source, kid) => usableKey(ring, kid, nowMs),
  }).ok;
}
