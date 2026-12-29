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
