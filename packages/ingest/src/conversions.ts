import type { ConversionState, StateAction } from '@waggle/contracts/enums';
import type { TenantTx } from '@waggle/db';
import { sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { EventRejection } from './errors';
import type { Stage } from './scope';

export interface ConversionRow {
  id: string;
  current_state: ConversionState;
  completed_section_keys: string[];
}

export interface ConversionKey {
  orgId: string;
  programId: string;
  subjectId: string;
  stageId: string;
  instanceKey: string;
}

export interface ProgressInput {
  completedSectionKeys: readonly string[];
  /** Undefined keeps the stored value, null clears it. */
  currentSectionKey: string | null | undefined;
  lastActiveAt: string | null | undefined;
}

// V3 §5.4. `entered` is absent: it creates the conversion and never changes an existing one.
const TRANSITIONS: Record<Exclude<StateAction, 'entered'>, { from: readonly ConversionState[]; to: ConversionState; needsReversible: boolean }> = {
  withdrawn: { from: ['active'], to: 'withdrawn', needsReversible: true },
  resubmitted: { from: ['withdrawn', 'deferred', 'declined'], to: 'active', needsReversible: false },
  declined: { from: ['active'], to: 'declined', needsReversible: true },
  deferred: { from: ['active'], to: 'deferred', needsReversible: false },
  reversed: { from: ['active'], to: 'reversed', needsReversible: true },
};

/** Null when the action does not lead anywhere from the current state. */
export function nextState(action: Exclude<StateAction, 'entered'>, current: ConversionState, stage: Pick<Stage, 'isReversible'>): ConversionState | null {
  const transition = TRANSITIONS[action];
  if (!transition.from.includes(current) || (transition.needsReversible && !stage.isReversible)) return null;
  return transition.to;
}

/** Completed sections only ever grow. The stored order never depends on the order of arrival. */
export function mergeSections(stage: Pick<Stage, 'sections'>, stored: readonly string[], incoming: readonly string[]): string[] {
  // A section that was removed from the stage keeps its place at the end instead of vanishing.
  const position = (key: string) => stage.sections.get(key) ?? Number.POSITIVE_INFINITY;
  return [...new Set([...stored, ...incoming])].sort((a, b) => {
    const [left, right] = [position(a), position(b)];
    if (left !== right) return left < right ? -1 : 1;
    return a < b ? -1 : 1;
  });
}

export function furthestPosition(stage: Pick<Stage, 'sections'>, completed: readonly string[]): number | null {
  const positions = completed.map((key) => stage.sections.get(key)).filter((position) => position !== undefined);
  return positions.length === 0 ? null : Math.max(...positions);
}

export function assertKnownSections(stage: Pick<Stage, 'sections'>, progress: ProgressInput): void {
  const named = [...progress.completedSectionKeys, ...(progress.currentSectionKey ? [progress.currentSectionKey] : [])];
  if (named.some((key) => !stage.sections.has(key))) throw new EventRejection('invalid_schema');
}

export async function lockConversion(trx: TenantTx, key: ConversionKey): Promise<ConversionRow | undefined> {
  return trx
    .selectFrom('conversion')
    .select(['id', 'current_state', 'completed_section_keys'])
    .where('org_id', '=', key.orgId)
    .where('program_id', '=', key.programId)
    .where('subject_id', '=', key.subjectId)
    .where('stage_id', '=', key.stageId)
    .where('instance_key', '=', key.instanceKey)
    .forUpdate()
    .executeTakeFirst();
}

export async function insertConversion(
  trx: TenantTx,
  key: ConversionKey,
  stage: Stage,
  input: ProgressInput & { enteredAt: string; selfReportedSource: string | null; isReturning: boolean | null },
): Promise<void> {
  const completed = mergeSections(stage, [], input.completedSectionKeys);
  await trx
    .insertInto('conversion')
    .values({
      org_id: key.orgId,
      id: uuidv7(),
      program_id: key.programId,
      subject_id: key.subjectId,
      stage_id: key.stageId,
      instance_key: key.instanceKey,
      // The subject lock makes max() + 1 safe.
      occurrence_seq: sql<number>`(
        select coalesce(max(c.occurrence_seq), 0) + 1 from conversion c
        where c.org_id = ${key.orgId} and c.program_id = ${key.programId} and c.subject_id = ${key.subjectId} and c.stage_id = ${key.stageId})`,
      entered_at: input.enteredAt,
      current_state: 'active',
      completed_section_keys: completed,
      current_section_key: input.currentSectionKey ?? null,
      furthest_section_position: furthestPosition(stage, completed),
      last_active_at: input.lastActiveAt ?? null,
      self_reported_source: input.selfReportedSource,
      is_returning: input.isReturning,
    })
    .execute();
}

/** entered_at is never touched: it stays anchored on the first entry (V3 §5.3). */
export async function updateConversion(
  trx: TenantTx,
  orgId: string,
  conversion: ConversionRow,
  stage: Stage,
  change: ProgressInput & { state?: ConversionState; selfReportedSource?: string | null; isReturning?: boolean | null },
): Promise<void> {
  const completed = mergeSections(stage, conversion.completed_section_keys, change.completedSectionKeys);
  await trx
    .updateTable('conversion')
    .set({
      completed_section_keys: completed,
      furthest_section_position: furthestPosition(stage, completed),
      ...(change.state === undefined ? {} : { current_state: change.state }),
      ...(change.currentSectionKey === undefined ? {} : { current_section_key: change.currentSectionKey }),
      // GREATEST ignores NULL, so the first report fills an empty column.
      ...(change.lastActiveAt ? { last_active_at: sql<Date>`greatest(last_active_at, ${change.lastActiveAt}::timestamptz)` } : {}),
      ...(change.selfReportedSource ? { self_reported_source: change.selfReportedSource } : {}),
      ...(change.isReturning == null ? {} : { is_returning: change.isReturning }),
    })
    .where('org_id', '=', orgId)
    .where('id', '=', conversion.id)
    .execute();
}
