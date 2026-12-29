import { SendgridWebhookSettingsSchema } from './config';

export { SendgridWebhookConfigSchema } from './config';
export * from './delivery-events';
export { messageIdHash } from './message-id-hash';
export { isP256PublicKeyPem } from './public-key';
export * from './signature';

/**
 * Stored in connection.connector_type for delivery-event webhooks (V3 §4.4).
 *
 * There is deliberately no capability manifest. The 16 fields of V3 §2.4 describe conversion origins;
 * this connection only feeds aggregate delivery counters, never subjects, touches or stages.
 */
export const SENDGRID_CONNECTOR_TYPE = 'sendgrid';

/** What the settings API needs to know about this connection type. A delivery connection always names its program. */
export const sendgridDeliveryWebhook = Object.freeze({
  connectorType: SENDGRID_CONNECTOR_TYPE,
  requiresProgramBinding: true,
  configSchema: SendgridWebhookSettingsSchema,
});
