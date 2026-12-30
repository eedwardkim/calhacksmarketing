import type { OriginErrorKey, RegistrySnapshotBody } from '@waggle/contracts';
import { createRegistryView, type OriginProgramConfig, type RegistryView, type VisitorWarning } from '@waggle/conversion-sdk';
import { serve } from './http-server';
import { generateSimulatorKeys, type SimulatorKeys } from './keys';
import { createOriginApp } from './origin-app';
import { createMemoryOutbox, type MemoryOutbox } from './outbox';
import { createPeople } from './people';
import { loadTenant, originConfig, type OriginPolicy, type SimulatedTenant, type SimulatedTenantKey } from './tenant';

export { CONSENT_COOKIE } from './origin-app';

export interface OriginSimulatorOptions {
  tenant: SimulatedTenantKey;
  /** Overrides what the fixture stores for the program, for example to try the cookie of mode M2. */
  policy?: Partial<OriginPolicy>;
  /** Keys that the test needs to know. All others are generated. */
  keys?: Partial<SimulatorKeys>;
  /** People with an unfinished form, for /incomplete. */
  incompletePeople?: number;
  now?: () => Date;
}

export interface OriginSimulator {
  /** `http://localhost:<port>` */
  url: string;
  tenant: SimulatedTenant;
  config: OriginProgramConfig;
  keys: SimulatorKeys;
  outbox: MemoryOutbox;
  /** What a real origin would add up for error_counts of daily_totals. */
  refErrors: readonly OriginErrorKey[];
  warnings: readonly VisitorWarning[];
  /** Publishes a registry snapshot in which this code is retired from now on. */
  retireRef(refCode: string): void;
  setReviewWindowActive(active: boolean): void;
  close(): Promise<void>;
}

/** Starts a tenant's conversion origin on a free port of localhost. The caller closes it. */
export async function startOriginSimulator(options: OriginSimulatorOptions): Promise<OriginSimulator> {
  const { now = () => new Date(), incompletePeople = 25 } = options;
  const tenant = loadTenant(options.tenant);
  const config = originConfig(tenant, options.policy);
  const keys = { ...generateSimulatorKeys(), ...options.keys };
  const outbox = createMemoryOutbox();
  const registry = createLocalRegistry(tenant, keys, now);
  const refErrors: OriginErrorKey[] = [];
  const warnings: VisitorWarning[] = [];
  let isReviewWindowActive = false;

  const server = await serve(createOriginApp({
    tenant,
    config,
    keys,
    registry: registry.current,
    outbox,
    people: createPeople(tenant.stages, incompletePeople, now()),
    isReviewWindowActive: () => isReviewWindowActive,
    now,
    onRefError: (key) => void refErrors.push(key),
    onWarning: (warning) => void warnings.push(warning),
  }));

  return {
    url: server.url,
    tenant,
    config,
    keys,
    outbox,
    refErrors,
    warnings,
    retireRef: registry.retire,
    setReviewWindowActive(active) {
      isReviewWindowActive = active;
    },
    close: server.close,
  };
}

/** Replaces the registry client, whose download and signature check need a running core. Never goes stale. */
function createLocalRegistry({ orgId, program, placements }: SimulatedTenant, { edge }: SimulatorKeys, now: () => Date) {
  const retiredAt = new Map<string, string>();

  return {
    current(): RegistryView {
      const entries = placements.map(({ id, refCode, isNurture }) => ({ ref_code: refCode, placement_ref_id: id, is_nurture: isNurture }));
      const body: RegistrySnapshotBody = {
        snapshot_version: 1 + retiredAt.size,
        program_key: program.key,
        org_id: orgId,
        issued_at: now().toISOString(),
        signing_kid: 1,
        active: entries.filter(({ ref_code }) => !retiredAt.has(ref_code)).map((entry) => ({ ...entry, version: 1 })),
        retired: entries.flatMap(({ ref_code, placement_ref_id }) => {
          const retired_at = retiredAt.get(ref_code);
          return retired_at === undefined ? [] : [{ ref_code, placement_ref_id, retired_at }];
        }),
        edge_verify_keys: Object.entries(edge.keys).map(([kid, entry]) => ({ kid: Number(kid), ...entry })),
      };
      // A view is what remains after verification, so nothing reads the signature any more.
      return createRegistryView({ ...body, signature: '' }, now());
    },
    retire(refCode: string): void {
      if (!placements.some((placement) => placement.refCode === refCode)) throw new RangeError('the tenant has no such placement');
      retiredAt.set(refCode, now().toISOString());
    },
  };
}
