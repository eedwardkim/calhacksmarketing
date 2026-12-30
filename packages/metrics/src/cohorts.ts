import { SMALL_SAMPLE_CI_MIN_N } from '@waggle/contracts';
import { DAY_MS, parseInstant } from './instant';

// Building a formatter costs far more than using one, and cohorts format every entry.
const dayFormatters = new Map<string, Intl.DateTimeFormat>();

/** The calendar day (YYYY-MM-DD) of an instant in an IANA timezone. */
export function zonedDay(instant: string | Date, timeZone: string): string {
  let formatter = dayFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    dayFormatters.set(timeZone, formatter);
  }
  const parts = new Map(formatter.formatToParts(new Date(instant)).map((part) => [part.type, part.value]));
  return `${parts.get('year')}-${parts.get('month')}-${parts.get('day')}`;
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The first instant whose local day is `day` or later. Usually local midnight, but a clock that jumps
 * over midnight starts the day at 01:00, and a zone that skips a whole day starts it with the next one.
 */
export function zonedDayStart(day: string, timeZone: string): Date {
  // Every UTC offset is shorter than a day, so the start lies between these two. Local days only move
  // forward under every rule in force since 2012, which is what lets the search halve the range.
  let before = Date.parse(day) - DAY_MS;
  let reached = Date.parse(day) + DAY_MS;
  while (reached - before > 1) {
    const middle = Math.floor((before + reached) / 2);
    if (zonedDay(new Date(middle), timeZone) >= day) reached = middle;
    else before = middle;
  }
  return new Date(reached);
}

export interface CohortRow {
  cohort_day: string;
  size: number;
  /** For an immature cohort only the outcomes seen so far. */
  converted: number;
  rate: number | null;
  matures_at: string;
  status: 'mature' | 'immature';
  label: 'Immature' | null;
  rankable: boolean;
}

/** D+N cohorts by local entry day (V3 §6). N counts calendar days, so a DST change does not move the cut-off. */
export function computeCohorts(input: {
  timezone: string;
  horizon_days: number;
  now: string;
  entries: readonly { entered_at: string; outcome_at: string | null }[];
}): CohortRow[] {
  const { timezone, horizon_days } = input;
  const nowMs = parseInstant(input.now);
  const counts = new Map<string, { size: number; converted: number }>();
  for (const { entered_at, outcome_at } of input.entries) {
    const day = zonedDay(entered_at, timezone);
    const cohort = counts.get(day) ?? { size: 0, converted: 0 };
    counts.set(day, cohort);
    cohort.size += 1;
    if (outcome_at === null || parseInstant(outcome_at) < parseInstant(entered_at)) continue;
    if (zonedDay(outcome_at, timezone) <= addDays(day, horizon_days)) cohort.converted += 1;
  }

  return [...counts]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([cohort_day, { size, converted }]) => {
      const maturesAt = zonedDayStart(addDays(cohort_day, horizon_days + 1), timezone);
      const mature = nowMs >= maturesAt.getTime();
      return {
        cohort_day,
        size,
        converted,
        rate: mature ? converted / size : null,
        matures_at: maturesAt.toISOString(),
        status: mature ? 'mature' : 'immature',
        label: mature ? null : 'Immature',
        rankable: mature && size >= SMALL_SAMPLE_CI_MIN_N,
      };
    });
}
