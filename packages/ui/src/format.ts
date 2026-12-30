/** Presentation only. An unavailable value is null, and null is never shown as a zero (V3 §1). */
export const EM_DASH = '—';

const COUNT = new Intl.NumberFormat('en-US');

export function formatCount(value: number | null): string {
  return value === null ? EM_DASH : COUNT.format(value);
}

export function formatCents(cents: number | null, currency: string): string {
  return cents === null ? EM_DASH : new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
}

/** `ratio` is a fraction: 0.125 is 12.5%. */
export function formatRatio(ratio: number | null): string {
  return ratio === null ? EM_DASH : `${(ratio * 100).toFixed(1)}%`;
}

const HOURS_AS_HOURS = 72;

/** Exact hours below 72, whole days from there on. */
export function formatIdle(hours: number): string {
  return hours < HOURS_AS_HOURS ? `${hours}h` : `${COUNT.format(Math.floor(hours / 24))}d`;
}

/** Shown in the program's own time zone, named, so nobody has to guess it. */
export function formatTimestamp(iso: string | null, timeZone: string): string {
  if (iso === null) return EM_DASH;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
  }).formatToParts(new Date(iso));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((candidate) => candidate.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')} ${part('timeZoneName')}`;
}
