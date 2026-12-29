import { RESERVED_SLUGS } from '@waggle/contracts/constants';
import { decodeSignedRef, isValidRef7, normalizeBareRef7, type SignedRefErrorCode } from '@waggle/contracts/ref-codec';

export type ShortPath =
  /** Nothing that could ever be published: a reserved or malformed path. */
  | { kind: 'none' }
  /** Looks like a ref but fails its own check, so no lookup can succeed. */
  | { kind: 'broken_ref'; text: string; reason: SignedRefErrorCode }
  /** `signedRef` is set when someone passed on a complete click ref instead of the bare code. */
  | { kind: 'code'; code: string; signedRef: string | null };

const MAX_CODE_LENGTH = 128;
const RESERVED: ReadonlySet<string> = new Set(RESERVED_SLUGS);
const SIGNED_SHAPE = /^[0-9A-Z]{7}\.[0-9A-Z]{36}$/;
/** The format short_binding.code allows for an alias. */
const ALIAS = /^(?:[a-z0-9-]+\/)?[a-z0-9][a-z0-9_.-]*$/;

/** Reads the path of a short link. Only a bare ref7 is forgiving about I, L and O (V3 §3.1). */
export function parseShortPath(pathname: string): ShortPath {
  const text = pathname.slice(1);
  const lower = text.toLowerCase();
  if (text === '' || text.length > MAX_CODE_LENGTH || RESERVED.has(lower.split('/', 1)[0] ?? '')) return { kind: 'none' };

  if (SIGNED_SHAPE.test(text)) {
    const decoded = decodeSignedRef(text);
    return decoded.ok ? { kind: 'code', code: decoded.ref7, signedRef: text } : { kind: 'broken_ref', text, reason: decoded.code };
  }
  const ref7 = normalizeBareRef7(text);
  // An alias is never shaped like a ref7, so a failed check character ends the search.
  if (ref7 !== null) return isValidRef7(ref7) ? { kind: 'code', code: ref7, signedRef: null } : { kind: 'broken_ref', text, reason: 'bad_checksum' };
  // Free text, such as an address somebody pasted, must not travel on in an event.
  return ALIAS.test(lower) ? { kind: 'code', code: lower, signedRef: null } : { kind: 'none' };
}

/** `?via=` names the link that led here (V3 §3.4). Anything but one well-formed ref is dropped. */
export function parseVia(raw: string | null): string | null {
  if (raw === null) return null;
  if (/^[0-9A-Za-z]{7}$/.test(raw)) {
    const ref7 = raw.toUpperCase();
    return isValidRef7(ref7) ? ref7 : null;
  }
  return decodeSignedRef(raw).ok ? raw : null;
}
