import { isDeepStrictEqual } from 'node:util';
import type { ConnectorRegistry, FrozenConnectorManifest } from '@waggle/connector-sdk';
import type { AudienceAgePolicy } from '@waggle/contracts/enums';
import { ApiError } from '../../../../lib/errors';

/** A higher rank protects more. */
const AGE_POLICY_RANK: Readonly<Record<AudienceAgePolicy, number>> = { adult_18_plus: 0, mixed_or_unknown: 1, under_18_forced_m0: 2 };

/**
 * A registered connector declares what it can do (V3 §2.4). A connection may switch capabilities off and
 * tighten the age policy, never the reverse. A type that is not registered has no declaration to exceed.
 */
export function assertWithinRegistered(connectors: ConnectorRegistry, connectorType: string, manifest: FrozenConnectorManifest): void {
  const registered = connectors.lookup(connectorType);
  if (registered && !isWithin(manifest, registered)) {
    throw new ApiError(422, 'capability_widening_forbidden', 'These capabilities go beyond what this connector offers. Set them again within its limits.');
  }
}

function isWithin(candidate: FrozenConnectorManifest, registered: FrozenConnectorManifest): boolean {
  return (Object.keys(registered) as (keyof FrozenConnectorManifest)[]).every((field) => {
    if (field === 'audience_age_policy') return AGE_POLICY_RANK[candidate[field]] >= AGE_POLICY_RANK[registered[field]];
    if (field.startsWith('supports_')) return candidate[field] === false || registered[field] === true;
    // Provenance and retention rules describe the connector itself, so they have to be the same.
    return isDeepStrictEqual(candidate[field], registered[field]);
  });
}
