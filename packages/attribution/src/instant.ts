const ISO_INSTANT = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?)(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Microseconds since the Unix epoch, the precision of PostgreSQL's timestamptz. Date.parse alone stops
 * at milliseconds, which could credit a touch that arrived just after the conversion.
 */
export function toEpochMicros(iso: string): bigint {
  const [, dateTime, fraction = '', offset] = ISO_INSTANT.exec(iso) ?? [];
  const wholeSeconds = Date.parse(`${dateTime}${offset}`);
  if (Number.isNaN(wholeSeconds)) throw new RangeError('expected an ISO 8601 timestamp with an offset');
  return BigInt(wholeSeconds) * 1_000n + BigInt(fraction.slice(0, 6).padEnd(6, '0'));
}
