import { describe, expect, it } from 'vitest';
import { addDays, computeCohorts, zonedDay, zonedDayStart } from './cohorts';

describe('zonedDay', () => {
  it('uses the calendar of the timezone', () => {
    expect(zonedDay('2026-03-08T04:59:59Z', 'America/New_York')).toBe('2026-03-07');
    expect(zonedDay('2026-03-08T05:00:00Z', 'America/New_York')).toBe('2026-03-08');
    expect(zonedDay(new Date('2026-03-08T10:00:00Z'), 'Pacific/Kiritimati')).toBe('2026-03-09');
    expect(zonedDay('2026-03-07T21:00:00-10:00', 'Pacific/Honolulu')).toBe('2026-03-07');
  });

  it('rejects bad input', () => {
    expect(() => zonedDay('not a time', 'UTC')).toThrow(RangeError);
    expect(() => zonedDay('2026-03-08T05:00:00Z', 'Nowhere/Nowhere')).toThrow(RangeError);
  });
});

describe('addDays', () => {
  it('counts calendar days', () => {
    expect(addDays('2026-03-05', 7)).toBe('2026-03-12');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('zonedDayStart', () => {
  const start = (day: string, timeZone: string) => zonedDayStart(day, timeZone).toISOString();

  it('is local midnight on ordinary days and on days with a change after midnight', () => {
    expect(start('2026-03-05', 'UTC')).toBe('2026-03-05T00:00:00.000Z');
    expect(start('2026-03-08', 'America/New_York')).toBe('2026-03-08T05:00:00.000Z');
    expect(start('2026-03-09', 'America/New_York')).toBe('2026-03-09T04:00:00.000Z');
    expect(start('2026-03-29', 'Europe/Berlin')).toBe('2026-03-28T23:00:00.000Z');
    expect(start('2026-03-30', 'Europe/Berlin')).toBe('2026-03-29T22:00:00.000Z');
    expect(start('2026-03-05', 'Asia/Kathmandu')).toBe('2026-03-04T18:15:00.000Z');
  });

  it('is 01:00 when the clock jumps over midnight', () => {
    // Santiago goes from -04 to -03 at midnight.
    expect(start('2026-09-06', 'America/Santiago')).toBe('2026-09-06T04:00:00.000Z');
    expect(start('2026-09-07', 'America/Santiago')).toBe('2026-09-07T03:00:00.000Z');
  });

  it('waits for the second midnight when the clock goes back to the previous day', () => {
    // At 24:00 on 4 April Santiago goes back to 23:00, still the 4th.
    expect(start('2026-04-05', 'America/Santiago')).toBe('2026-04-05T04:00:00.000Z');
  });

  it('takes the first midnight when the clock goes back to it', () => {
    // At 01:00 on 1 November Havana goes back to 00:00, still the 1st.
    expect(start('2026-11-01', 'America/Havana')).toBe('2026-11-01T04:00:00.000Z');
  });

  it('is the start of the next day when a zone skips one', () => {
    // Samoa crossed the date line and had no 30 December 2011.
    expect(start('2011-12-30', 'Pacific/Apia')).toBe('2011-12-30T10:00:00.000Z');
    expect(start('2011-12-31', 'Pacific/Apia')).toBe('2011-12-30T10:00:00.000Z');
  });
});

describe('computeCohorts', () => {
  const LATER = '2027-06-01T00:00:00Z';

  // The outcome is placed on the last second of D+7 and then on the first second after it.
  it.each([
    ['America/New_York, spring forward', 'America/New_York', '2026-03-05T17:00:00Z', '2026-03-05', '2026-03-13T04:00:00.000Z'],
    ['America/New_York, fall back', 'America/New_York', '2026-10-28T17:00:00Z', '2026-10-28', '2026-11-05T05:00:00.000Z'],
    ['Europe/Berlin, spring forward', 'Europe/Berlin', '2026-03-25T12:00:00Z', '2026-03-25', '2026-04-01T22:00:00.000Z'],
    ['Europe/Berlin, fall back', 'Europe/Berlin', '2026-10-20T12:00:00Z', '2026-10-20', '2026-10-27T23:00:00.000Z'],
    ['America/Santiago, cut-off on the skipped midnight', 'America/Santiago', '2026-08-29T12:00:00Z', '2026-08-29', '2026-09-06T04:00:00.000Z'],
    ['America/Santiago, cut-off on the repeated hour', 'America/Santiago', '2026-03-28T12:00:00Z', '2026-03-28', '2026-04-05T04:00:00.000Z'],
  ])('ends D+7 with the local day: %s', (_name, timezone, entered_at, cohort_day, matures_at) => {
    const cohortWith = (outcomeMs: number) =>
      computeCohorts({
        timezone,
        horizon_days: 7,
        now: LATER,
        entries: [{ entered_at, outcome_at: new Date(outcomeMs).toISOString() }],
      });
    const end = Date.parse(matures_at);
    expect(cohortWith(end - 1000)).toEqual([
      { cohort_day, size: 1, converted: 1, rate: 1, matures_at, status: 'mature', label: null, rankable: false },
    ]);
    expect(cohortWith(end)[0]).toMatchObject({ converted: 0, rate: 0 });
  });

  it('matures at the start of day D+8 and shows no rate before', () => {
    const cohortAt = (now: string) =>
      computeCohorts({
        timezone: 'UTC',
        horizon_days: 7,
        now,
        entries: [
          { entered_at: '2026-05-01T23:59:59Z', outcome_at: '2026-05-02T00:00:00Z' },
          { entered_at: '2026-05-01T00:00:00Z', outcome_at: null },
        ],
      });
    const cohort = { cohort_day: '2026-05-01', size: 2, converted: 1, matures_at: '2026-05-09T00:00:00.000Z', rankable: false };
    expect(cohortAt('2026-05-08T23:59:59.999Z')).toEqual([{ ...cohort, rate: null, status: 'immature', label: 'Immature' }]);
    expect(cohortAt('2026-05-09T00:00:00Z')).toEqual([{ ...cohort, rate: 0.5, status: 'mature', label: null }]);
  });

  it('counts an outcome at the moment of entry, but none before it', () => {
    const converted = (outcome_at: string) =>
      computeCohorts({ timezone: 'UTC', horizon_days: 0, now: LATER, entries: [{ entered_at: '2026-05-01T10:00:00Z', outcome_at }] })[0]
        ?.converted;
    expect(converted('2026-05-01T10:00:00Z')).toBe(1);
    expect(converted('2026-05-01T09:59:59Z')).toBe(0);
    expect(converted('2026-05-01T23:59:59Z')).toBe(1);
    expect(converted('2026-05-02T00:00:00Z')).toBe(0);
  });

  it('ranks mature cohorts from 30 entries on', () => {
    const cohort = (size: number, now: string) =>
      computeCohorts({
        timezone: 'UTC',
        horizon_days: 7,
        now,
        entries: Array.from({ length: size }, () => ({ entered_at: '2026-05-01T10:00:00Z', outcome_at: null })),
      })[0]?.rankable;
    expect(cohort(29, LATER)).toBe(false);
    expect(cohort(30, LATER)).toBe(true);
    expect(cohort(30, '2026-05-08T00:00:00Z')).toBe(false);
  });

  it('sorts cohorts by day', () => {
    const entries = ['2026-05-03', '2026-04-30', '2026-05-01'].map((day) => ({ entered_at: `${day}T12:00:00Z`, outcome_at: null }));
    const days = computeCohorts({ timezone: 'UTC', horizon_days: 7, now: LATER, entries }).map((cohort) => cohort.cohort_day);
    expect(days).toEqual(['2026-04-30', '2026-05-01', '2026-05-03']);
    expect(computeCohorts({ timezone: 'UTC', horizon_days: 7, now: LATER, entries: [] })).toEqual([]);
  });

  it('rejects timestamps it cannot read', () => {
    const entries = [{ entered_at: '2026-05-01T10:00:00Z', outcome_at: 'soon' }];
    expect(() => computeCohorts({ timezone: 'UTC', horizon_days: 7, now: LATER, entries })).toThrow(RangeError);
    expect(() => computeCohorts({ timezone: 'UTC', horizon_days: 7, now: 'today', entries: [] })).toThrow(RangeError);
  });
});
