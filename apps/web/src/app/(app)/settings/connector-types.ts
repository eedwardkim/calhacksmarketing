import { type ConnectorRegistry, type DeliveryWebhookRegistry, DISABLED_MANIFEST } from '@waggle/connector-sdk';
import type { ConnectorType } from '../../../components/settings/types';

/** Both kinds of the installation. A delivery webhook declares no capabilities, so its limit is none. */
export function listConnectorTypes(connectors: ConnectorRegistry, deliveryWebhooks: DeliveryWebhookRegistry): ConnectorType[] {
  return [
    ...connectors.connectorTypes().map((type) => ({ type, deliveryOnly: false, manifest: connectors.lookup(type) ?? DISABLED_MANIFEST })),
    ...deliveryWebhooks.connectorTypes().map((type) => ({ type, deliveryOnly: true, manifest: DISABLED_MANIFEST })),
  ];
}
