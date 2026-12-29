import { createHmac, timingSafeEqual } from 'node:crypto';
import { CLOCK_SKEW_MAX_S } from '@waggle/contracts/constants';

// Request checks shared by the signed push endpoints (V3 §4.1, §4.2, §4.4).

const SIGNATURE = /^v1=([0-9a-f]{64})$/;
const UNIX_SECONDS = /^\d{1,12}$/;

export class PayloadTooLargeError extends Error {
  constructor() {
    super('request body exceeds the limit');
    this.name = 'PayloadTooLargeError';
  }
}

/** Counts bytes while streaming, so an absent or false Content-Length cannot make the process buffer more than the limit. */
export async function readBodyWithLimit(request: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new PayloadTooLargeError();
  if (request.body === null) return new Uint8Array(0);

  const chunks: Uint8Array[] = [];
  let received = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      // The peer may already be gone; the limit is what gets reported either way.
      await reader.cancel().catch(() => undefined);
      throw new PayloadTooLargeError();
    }
    chunks.push(value);
  }

  const body = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export function isFreshUnixTimestamp(value: string | null, now: Date): value is string {
  if (value === null || !UNIX_SECONDS.test(value)) return false;
  return Math.abs(now.getTime() / 1000 - Number(value)) <= CLOCK_SKEW_MAX_S;
}

/** `X-Signature: v1=<hex>` over the signed header values, each followed by a dot, and then the raw body bytes. */
export function verifyBodySignature(input: {
  secret: Uint8Array;
  signature: string | null;
  signedHeaders: readonly string[];
  body: Uint8Array;
}): boolean {
  const presented = SIGNATURE.exec(input.signature ?? '')?.[1];
  if (presented === undefined) return false;
  const mac = createHmac('sha256', input.secret);
  for (const value of input.signedHeaders) mac.update(`${value}.`, 'utf8');
  mac.update(input.body);
  return timingSafeEqual(mac.digest(), Buffer.from(presented, 'hex'));
}

/** Comparing keyed digests hides both the content and the length of the expected token. */
export function secretTextEquals(expected: string, presented: string): boolean {
  const digest = (value: string) => createHmac('sha256', 'waggle.compare.v1').update(value, 'utf8').digest();
  return timingSafeEqual(digest(expected), digest(presented));
}

export function bearerToken(request: Request): string | null {
  return /^Bearer ([\x21-\x7e]{1,512})$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? null;
}

/** Undefined for anything that is not one JSON text in valid UTF-8. */
export function parseJsonBody(body: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    return undefined;
  }
}
