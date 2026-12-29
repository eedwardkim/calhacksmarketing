import type { TrafficClassifierPort } from '@waggle/contracts/ports';

const PREFETCH_SIGNALS: readonly (readonly [header: string, value: string])[] = [
  ['next-router-prefetch', '1'], ['purpose', 'prefetch'], ['sec-purpose', 'prefetch'], ['x-purpose', 'preview'], ['x-moz', 'prefetch'],
];

/** Stands in for packages/traffic, which L4 owns. Knows the prefetch headers of V3 §3.2 and nothing about bots. */
export const stubClassifier: TrafficClassifierPort = {
  classify({ method, headers }) {
    const isPrefetch = method !== 'GET' || PREFETCH_SIGNALS.some(([name, value]) => headers[name]?.toLowerCase().startsWith(value));
    return { isPrefetch, trafficClass: isPrefetch ? 'prefetch' : 'human', deviceClass: 'desktop' };
  },
  async hashDailyIp(rawIp, dayUtc, saltBytes) {
    if (rawIp === null) return null;
    const input = new TextEncoder().encode(`${dayUtc}|${rawIp}|${saltBytes.join(',')}`);
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', input)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  },
};
