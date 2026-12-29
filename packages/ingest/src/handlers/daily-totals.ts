import { dailyTotalsDedupeKey } from '@waggle/contracts/ingest';
import { sql } from 'kysely';
import { claimDedupe } from '../dedupe';
import { EventRejection } from '../errors';
import { insertEvent } from '../stored-event';
import { isAfterWithSkew } from '../touches';
import type { EventHandler } from './types';

/** Cumulative totals of the origin, kept apart from core's own counts so that the two can be compared (V3 §4.1 #5). */
export const handleDailyTotals: EventHandler<'daily_totals'> = async (trx, scope, event) => {
  const { payload } = event;
  const receivedAt = scope.receivedAt.toISOString();
  // The latest sent_at wins, so one far in the future would shut out every correction after it.
  if (isAfterWithSkew(scope.sentAt, receivedAt)) throw new EventRejection('future_timestamp');
  if (canonicalTimeZone(payload.timezone) !== canonicalTimeZone(scope.program.timezone)) throw new EventRejection('invalid_schema');
  if (payload.day > calendarDay(scope.receivedAt, scope.program.timezone)) throw new EventRejection('future_timestamp');
  if (Object.keys(payload.stage_counts).some((key) => !scope.stages.has(key))) throw new EventRejection('unknown_stage_key');

  const key = dailyTotalsDedupeKey({ connectorId: scope.connectorId, eventId: event.event_id });
  if (!(await claimDedupe(trx, { orgId: scope.orgId, key, occurredAt: event.occurred_at, subjectIdHash: null }))) return 'duplicate';

  const totals = {
    timezone: payload.timezone,
    sent_at: scope.sentAt,
    arrivals_count: payload.arrivals_count,
    binds_count: payload.binds_count,
    opt_outs_count: payload.opt_outs_count,
    stage_counts_json: payload.stage_counts,
    error_counts_json: payload.error_counts,
    updated_at: sql<Date>`now()`,
  };
  await trx
    .insertInto('origin_daily_total')
    .values({ org_id: scope.orgId, program_id: scope.program.id, day: payload.day, connector_id: scope.connectorId, ...totals })
    .onConflict((oc) =>
      oc
        .columns(['org_id', 'program_id', 'day', 'connector_id'])
        .doUpdateSet(totals)
        .where('origin_daily_total.sent_at', '<=', sql<Date>`excluded.sent_at`),
    )
    .execute();
  await insertEvent(trx, {
    orgId: scope.orgId,
    programId: scope.program.id,
    connectorId: scope.connectorId,
    eventId: event.event_id,
    eventType: event.event_type,
    occurredAt: event.occurred_at,
    provenance: event.provenance,
    payload: { ...payload },
  });
  return 'accepted';
};

/** Aliases such as "US/Pacific" and "America/Los_Angeles" name the same zone. */
function canonicalTimeZone(timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions().timeZone;
}

function calendarDay(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}
