const CONNECTOR_TYPE = /^[a-z][a-z0-9_-]{0,63}$/;

/** The value of connection.connector_type, whichever kind of connector it names. */
export function assertConnectorType(connectorType: string): void {
  if (!CONNECTOR_TYPE.test(connectorType)) {
    throw new RangeError('connectorType must be a lowercase identifier of at most 64 characters');
  }
}
