import type { TrafficClassifierPort } from '@waggle/contracts';
import { classify } from './classify';
import { hashDailyIp } from './daily-ip';

/** Pure: the caller passes the salt and the day, so there is nothing to inject (V3 §9.3). */
export type TrafficClassifierPortDeps = Readonly<Record<string, never>>;

export function createTrafficClassifierPort(_deps: TrafficClassifierPortDeps = {}): TrafficClassifierPort {
  return { classify, hashDailyIp };
}
