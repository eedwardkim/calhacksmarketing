import type { TrafficClass, TrafficClassifierPort } from '@waggle/contracts';
import { deviceClassOf, isBot, isBrowser, isUnfurler } from './user-agent';

type ClassifyInput = Parameters<TrafficClassifierPort['classify']>[0];
type Classification = ReturnType<TrafficClassifierPort['classify']>;

export function classify({ method, userAgent, headers }: ClassifyInput): Classification {
  const signal = speculativeSignal(method, headers);
  return {
    isPrefetch: signal !== null,
    trafficClass: trafficClassOf(signal, userAgent ?? ''),
    deviceClass: deviceClassOf(userAgent ?? ''),
  };
}

/**
 * Requests that show nothing to a person yet (V3 §3.2). The absence of Sec-Fetch-* is not on the list:
 * older browsers and many webviews never send it, and their clicks are real.
 */
function speculativeSignal(method: string, headers: ClassifyInput['headers']): 'prefetch' | 'preview' | null {
  const has = (name: string, token: string) => headerTokens(headers, name).includes(token);
  if (has('x-purpose', 'preview')) return 'preview';
  const isPrefetch =
    /^(?:head|options)$/i.test(method) ||
    has('next-router-prefetch', '1') ||
    has('purpose', 'prefetch') ||
    has('sec-purpose', 'prefetch') ||
    has('x-moz', 'prefetch');
  return isPrefetch ? 'prefetch' : null;
}

/** Values such as "prefetch;prerender" carry parameters. A plain record may also repeat a name in another case. */
function headerTokens(headers: ClassifyInput['headers'], name: string): string[] {
  return Object.entries(headers)
    .filter(([key]) => key.toLowerCase() === name)
    .flatMap(([, value]) => (value ?? '').toLowerCase().split(/[\s,;]+/));
}

function trafficClassOf(signal: 'prefetch' | 'preview' | null, userAgent: string): TrafficClass {
  if (signal === 'preview' || isUnfurler(userAgent)) return 'preview';
  if (signal === 'prefetch') return 'prefetch';
  if (isBot(userAgent)) return 'bot';
  return isBrowser(userAgent) ? 'human' : 'unknown';
}
