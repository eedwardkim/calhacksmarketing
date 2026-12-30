import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  assertDistinctConnectorTypes, createConnectorRegistry, createDeliveryWebhookRegistry, type DeliveryWebhookDefinition, webhookGenericConnector,
} from './index';

const webhook = (connectorType: string): DeliveryWebhookDefinition => ({ connectorType, requiresProgramBinding: true, configSchema: z.looseObject({}) });

describe('createDeliveryWebhookRegistry', () => {
  it('returns a frozen descriptor by connector type', () => {
    const definition = webhook('mail-events');
    const registry = createDeliveryWebhookRegistry([definition, webhook('sms-events')]);
    expect(registry.lookup('mail-events')).toEqual(definition);
    expect(Object.isFrozen(registry.lookup('mail-events'))).toBe(true);
    expect(registry.connectorTypes()).toEqual(['mail-events', 'sms-events']);
  });

  it('knows nothing about unregistered or inherited names', () => {
    const registry = createDeliveryWebhookRegistry([]);
    expect([registry.lookup('mail-events'), registry.lookup('constructor')]).toEqual([undefined, undefined]);
  });

  it.each(['', 'Mail', '1st', 'has space', 'a'.repeat(65)])('refuses the type %j', (connectorType) => {
    expect(() => createDeliveryWebhookRegistry([webhook(connectorType)])).toThrow(RangeError);
  });

  it('refuses duplicates', () => {
    expect(() => createDeliveryWebhookRegistry([webhook('mail-events'), webhook('mail-events')])).toThrow('registered twice');
  });
});

describe('assertDistinctConnectorTypes', () => {
  const connectors = createConnectorRegistry([webhookGenericConnector]);

  it('accepts registries without a common type', () => {
    expect(() => assertDistinctConnectorTypes(connectors, createDeliveryWebhookRegistry([webhook('mail-events')]))).not.toThrow();
  });

  it('refuses a type that is a conversion connector and a delivery webhook', () => {
    const { connectorType } = webhookGenericConnector;
    const deliveryWebhooks = createDeliveryWebhookRegistry([webhook('mail-events'), webhook(connectorType)]);
    expect(() => assertDistinctConnectorTypes(connectors, deliveryWebhooks)).toThrow(connectorType);
  });
});
