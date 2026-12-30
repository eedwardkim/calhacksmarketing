import { createConnectorRegistry, createDeliveryWebhookRegistry, DISABLED_MANIFEST, webhookGenericConnector } from '@waggle/connector-sdk';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { listConnectorTypes } from './connector-types';

it('lists both kinds, and gives a delivery webhook no capability to offer', () => {
  const deliveries = createDeliveryWebhookRegistry([{ connectorType: 'mail-events', requiresProgramBinding: true, configSchema: z.unknown() }]);
  expect(listConnectorTypes(createConnectorRegistry([webhookGenericConnector]), deliveries)).toEqual([
    { type: webhookGenericConnector.connectorType, deliveryOnly: false, manifest: webhookGenericConnector.manifest },
    { type: 'mail-events', deliveryOnly: true, manifest: DISABLED_MANIFEST },
  ]);
});
