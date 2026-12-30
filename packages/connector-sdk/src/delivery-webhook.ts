import type { z } from 'zod';
import { assertConnectorType } from './connector-type';

/**
 * A connection that only receives delivery events (V3 §2.4, §4.4). It is not a conversion connector, so it
 * has no manifest to declare: its connections store exactly DISABLED_MANIFEST.
 */
export interface DeliveryWebhookDefinition {
  /** Stored in connection.connector_type. */
  readonly connectorType: string;
  /** Delivery counters belong to one program, so there is no organization-wide form. */
  readonly requiresProgramBinding: true;
  /** What connection.config_json may hold. Keys that are still missing have to pass. */
  readonly configSchema: z.ZodType;
}

export interface DeliveryWebhookRegistry {
  /** The descriptor of a delivery-webhook type, or undefined for every other connector type. */
  lookup(connectorType: string): DeliveryWebhookDefinition | undefined;
  connectorTypes(): string[];
}

export function createDeliveryWebhookRegistry(definitions: Iterable<DeliveryWebhookDefinition>): DeliveryWebhookRegistry {
  const webhooks = new Map<string, DeliveryWebhookDefinition>();
  for (const definition of definitions) {
    const { connectorType } = definition;
    assertConnectorType(connectorType);
    if (webhooks.has(connectorType)) throw new Error(`delivery webhook type registered twice: ${connectorType}`);
    webhooks.set(connectorType, Object.freeze({ ...definition }));
  }
  return {
    lookup: (connectorType) => webhooks.get(connectorType),
    connectorTypes: () => [...webhooks.keys()],
  };
}

interface TypeList {
  connectorTypes(): string[];
}

/** One type cannot be both: the first kind declares what it reports, the second reports no conversions at all. */
export function assertDistinctConnectorTypes(connectors: TypeList, deliveryWebhooks: TypeList): void {
  const conversionTypes = new Set(connectors.connectorTypes());
  const shared = deliveryWebhooks.connectorTypes().filter((connectorType) => conversionTypes.has(connectorType));
  if (shared.length > 0) throw new Error(`connector type registered as conversion connector and delivery webhook: ${shared.join(', ')}`);
}
