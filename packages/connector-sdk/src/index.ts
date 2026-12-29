import { ConnectorCapabilityManifestSchema, type ConnectorCapabilityManifest } from '@waggle/contracts';

type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;

export type FrozenConnectorManifest = DeepReadonly<ConnectorCapabilityManifest>;

export interface ConnectorDefinition {
  /** Stored in connection.connector_type. A lookup key only: core branches on capabilities (V3 §2.4). */
  readonly connectorType: string;
  readonly manifest: FrozenConnectorManifest;
}

const CONNECTOR_TYPE = /^[a-z][a-z0-9_-]{0,63}$/;

function deepFreeze<T>(value: T): DeepReadonly<T> {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value as DeepReadonly<T>;
}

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
