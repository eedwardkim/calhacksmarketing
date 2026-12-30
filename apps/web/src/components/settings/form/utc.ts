const MINUTES = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** For <input type="datetime-local">, which has no time zone of its own. Its label has to say UTC. */
export const toUtcInput = (iso: string | null): string => (iso === null ? '' : new Date(iso).toISOString().slice(0, 16));

/**
 * Null is an empty field, undefined is no date. The stored value, which may have seconds that the field
 * cannot show, comes back as it was when nobody changed the field.
 */
export function fromUtcInput(text: string, stored: string | null = null): string | null | undefined {
  if (text === toUtcInput(stored)) return stored;
  if (text === '') return null;
  return MINUTES.test(text) && !Number.isNaN(Date.parse(`${text}Z`)) ? `${text}:00Z` : undefined;
}
