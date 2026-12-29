/**
 * Stored in connection.connector_type for delivery-event webhooks (V3 §4.4).
 *
 * There is deliberately no capability manifest. The 16 fields of V3 §2.4 describe conversion origins;
 * this connection only feeds aggregate delivery counters, never subjects, touches or stages.
 */
export const SENDGRID_CONNECTOR_TYPE = 'sendgrid';
