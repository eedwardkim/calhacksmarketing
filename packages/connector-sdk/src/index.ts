import { ConnectorCapabilityManifestSchema } from '@waggle/contracts';
import { deepFreeze, type FrozenConnectorManifest } from './frozen-manifest';

export type { FrozenConnectorManifest } from './frozen-manifest';
export * from './manifest-rules';
export * from './outbound-url';

export interface ConnectorDefinition {
  /** Stored in connection.connector_type. A lookup key only: core branches on capabilities (V3 §2.4). */
  readonly connectorType: string;
  readonly manifest: FrozenConnectorManifest;
}

const CONNECTOR_TYPE = /^[a-z][a-z0-9_-]{0,63}$/;

/** Validates the exact 16-field manifest and freezes a copy of it. Throws on any missing or unknown field. */
export function defineConnector(definition: ConnectorDefinition): ConnectorDefinition {
  if (!CONNECTOR_TYPE.test(definition.connectorType)) {
    throw new RangeError('connectorType must be a lowercase identifier of at most 64 characters');
  }
  return Object.freeze({
    connectorType: definition.connectorType,
    manifest: deepFreeze(ConnectorCapabilityManifestSchema.parse(definition.manifest)),
  });
}

/**
 * Any origin that reports conversions by webhook or CSV upload. For a new connection this is the default,
 * and the most it can be granted. At runtime connection.capability_manifest_json decides, not this.
 */
export const webhookGenericConnector = defineConnector({
  connectorType: 'webhook-generic',
  manifest: {
    supports_arrival_logging: false,
    supports_edge_wrap: true,
    supports_first_party_cookie: false,
    supports_login_state_carry: false,
    supports_multi_touch: false,
    supports_stage_progress: false,
    supports_incomplete_pii_lookup: false,
    supports_origin_reminders: false,
    supports_self_report: false,
    supports_decision_blindness: false,
    supports_opt_out: false,
    supports_erasure_webhook: false,
    supports_repeat_conversions: true,
    audience_age_policy: 'adult_18_plus',
    data_provenance_class: 'client_supplied',
    required_retention_rules: [], // client-supplied data has no fixed retention period (V3 §5.4)
  },
});

export interface ConnectorRegistry {
  /** The manifest declared for a connector type, or undefined when none is registered. */
  lookup(connectorType: string): FrozenConnectorManifest | undefined;
  connectorTypes(): string[];
}

/** Revalidates every definition, so a hand-built object cannot bypass defineConnector at boot (V3 §2.4). */
export function createConnectorRegistry(definitions: Iterable<ConnectorDefinition>): ConnectorRegistry {
  const manifests = new Map<string, FrozenConnectorManifest>();
  for (const definition of definitions) {
    const { connectorType, manifest } = defineConnector(definition);
    if (manifests.has(connectorType)) throw new Error(`connector type registered twice: ${connectorType}`);
    manifests.set(connectorType, manifest);
  }
  return {
    lookup: (connectorType) => manifests.get(connectorType),
    connectorTypes: () => [...manifests.keys()],
  };
}
