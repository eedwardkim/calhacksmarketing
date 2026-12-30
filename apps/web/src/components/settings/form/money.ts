const DECIMAL = /^(\d{1,12})(?:\.(\d{1,2}))?$/;

/** Null is an empty field, which never means zero. Undefined is text that is not an amount. */
export function parseCents(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const match = DECIMAL.exec(trimmed);
  // Joined as digits, not multiplied: 1.15 * 100 is not 115.
  return match ? Number(`${match[1]}${(match[2] ?? '').padEnd(2, '0')}`) : undefined;
}

export function centsToInput(cents: number | null): string {
  if (cents === null) return '';
  const digits = String(cents).padStart(3, '0');
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
