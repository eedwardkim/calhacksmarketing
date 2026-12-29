import { createUnimplementedPort, type TrafficClassifierPort } from '@waggle/contracts';

/** Pure: the caller passes the salt and the day, so there is nothing to inject (V3 §9.3). */
export type TrafficClassifierPortDeps = Readonly<Record<string, never>>;

export function createTrafficClassifierPort(_deps: TrafficClassifierPortDeps = {}): TrafficClassifierPort {
  return createUnimplementedPort<TrafficClassifierPort>('TrafficClassifierPort', 'L4');
}
