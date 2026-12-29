import { decodeKey32, type HmacKeyring } from '@waggle/contracts';

// Keyring metadata of V3 §9.5. A key that stopped signing keeps verifying until verify_until, so refs and
// cookies survive a rotation.

export function unixSeconds(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}

export function canVerifyAt(entry: { verify_until: string | null }, nowUnix: number): boolean {
  return entry.verify_until === null || nowUnix * 1000 < Date.parse(entry.verify_until);
}

/** The entry for `kid`, or null when it is unknown or past verify_until. */
export function verificationEntry<Entry extends { verify_until: string | null }>(
  ring: { keys: Readonly<Record<string, Entry>> } | undefined,
  kid: number,
  nowUnix: number,
): Entry | null {
  const name = String(kid);
  const entry = ring && Object.hasOwn(ring.keys, name) ? ring.keys[name] : undefined;
  return entry && canVerifyAt(entry, nowUnix) ? entry : null;
}

export function verificationKey(ring: HmacKeyring | undefined, kid: number, nowUnix: number): Uint8Array | null {
  const entry = verificationEntry(ring, kid, nowUnix);
  return entry && decodeKey32(entry.key_b64);
}

/** Throws when the active key is not valid yet or no longer: signing with it would produce dead refs. */
export function activeKey(ring: HmacKeyring, nowUnix: number): { kid: number; key: Uint8Array } {
  const kid = ring.active_kid;
  const entry = verificationEntry(ring, kid, nowUnix);
  if (!entry || Date.parse(entry.valid_from) > nowUnix * 1000) throw new Error(`active key ${kid} is not usable now`);
  return { kid, key: decodeKey32(entry.key_b64) };
}
