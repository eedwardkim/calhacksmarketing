import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { assertSafeOutboundUrl, createGuardedLookup, type HostResolver } from '@waggle/connector-sdk';

const DNS_TIMEOUT_MS = 2_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

export interface OutboundRequest {
  method?: 'GET' | 'HEAD' | 'POST';
  headers?: Record<string, string>;
  body?: string;
}

export interface OutboundResponse {
  status: number;
  body: string;
}

/** The only way for a connector job to reach the network (V3 §8 #5). */
export type Outbound = (url: string, request?: OutboundRequest) => Promise<OutboundResponse>;

export const systemResolver: HostResolver = async (hostname) => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('DNS lookup timed out')), DNS_TIMEOUT_MS);
  });
  try {
    return (await Promise.race([lookup(hostname, { all: true }), timeout])).map(({ address }) => address);
  } finally {
    clearTimeout(timer);
  }
};

export class OutboundRequestError extends Error {
  constructor(readonly code: 'request_failed' | 'request_timeout' | 'response_too_large') {
    super(`outbound request: ${code}`);
    this.name = 'OutboundRequestError';
  }
}

/**
 * Checks the URL, then connects only to addresses that were checked at that very moment: a name could
 * resolve to an inner address between the two. Redirects are returned and never followed.
 */
export function createOutbound(resolve: HostResolver): Outbound {
  return async (raw, { method = 'GET', headers = {}, body } = {}) => {
    const { url } = await assertSafeOutboundUrl(raw, { resolve });
    return new Promise<OutboundResponse>((settle, reject) => {
      const outgoing = request(url, { method, headers, agent: false, lookup: createGuardedLookup(resolve) as never, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }, (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_RESPONSE_BYTES) outgoing.destroy(new OutboundRequestError('response_too_large'));
          else chunks.push(chunk);
        });
        response.on('end', () => settle({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        response.on('error', () => reject(new OutboundRequestError('request_failed')));
      });
      outgoing.on('error', (error: Error & { code?: unknown }) => {
        // The original message names the host and its address, so only known classes go further.
        if (error instanceof OutboundRequestError || error.name === 'OutboundUrlError') reject(error);
        else reject(new OutboundRequestError(error.name === 'AbortError' || error.name === 'TimeoutError' ? 'request_timeout' : 'request_failed'));
      });
      outgoing.end(body);
    });
  };
}
