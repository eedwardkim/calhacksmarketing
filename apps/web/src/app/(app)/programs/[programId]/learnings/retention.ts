import { SMALL_SAMPLE_SUPPRESS_N } from '@waggle/contracts/constants';
import type { TenantTx } from '@waggle/db';
import { applySuppression } from '@waggle/metrics';
import { sql } from 'kysely';
import { type Cell, cellOf } from '../../../../../components/learnings/cell';
import type { RetentionData } from '../../../../../components/learnings/retention';
import { loadProgramContext } from '../../../../api/views/_lib/program';

interface GroupCount {
  is_returning: boolean;
  column: string;
  people: number;
}

const GROUPS = [
  { key: 'first_time', label: 'First time', returning: false },
  { key: 'returning', label: 'Returning', returning: true },
] as const;
const TOTAL = 'total';
const PEOPLE = 'people';
const REFERRED = 'referred';
const stageColumn = (key: string) => `stage:${key}`;

/** Counts only. The rows stand for single people, so no key of theirs ever leaves the database. */
export async function loadRetention(trx: TenantTx, orgId: string, programId: string): Promise<RetentionData | null> {
  // Without the stages that decision blindness hides.
  const { stages } = await loadProgramContext(trx, orgId, programId, undefined);
  const { rows: groups } = await sql<{ is_returning: boolean; people: number; referred: number }>`
    select is_returning, count(*)::int as people, count(referrer_cohort_key)::int as referred
    from series_cohort_membership where org_id = ${orgId} and program_id = ${programId}
    group by is_returning
  `.execute(trx);
  if (groups.length === 0) return null;
  const { rows: outcomes } = await sql<{ is_returning: boolean; stage_key: string; people: number }>`
    select m.is_returning, s.stage_key, count(*)::int as people
    from series_cohort_membership m cross join unnest(${stages.map(({ key }) => key)}::text[]) s(stage_key)
    where m.org_id = ${orgId} and m.program_id = ${programId} and m.stage_outcomes_json -> s.stage_key = 'true'::jsonb
    group by m.is_returning, s.stage_key
  `.execute(trx);

  const counts: GroupCount[] = [
    ...groups.flatMap(({ is_returning, people, referred }) => [{ is_returning, column: PEOPLE, people }, { is_returning, column: REFERRED, people: referred }]),
    ...outcomes.map(({ is_returning, stage_key, people }) => ({ is_returning, column: stageColumn(stage_key), people })),
  ];
  const columns = [
    { key: PEOPLE, label: 'People' },
    { key: REFERRED, label: 'Referred' },
    ...stages.map(({ key, label }) => ({ key: stageColumn(key), label })),
  ];
  const suppressed = columns.map(({ key }) => suppressColumn(counts.filter(({ column }) => column === key)));
  const row = (key: string, label: string) => ({ key, label, cells: suppressed.flatMap((column) => column.get(key) ?? []) });
  return { columns, rows: GROUPS.map(({ key, label }) => row(key, label)), total: row(TOTAL, 'Total') };
}

/** Each column counts other people, so each one is suppressed by its own numbers. */
function suppressColumn(counts: readonly GroupCount[]): Map<string, Cell> {
  const row = (row_key: string, people: number) => ({ row_key, label: row_key, sample_n: people, metrics: { people }, provenance: [] });
  const rows = GROUPS.map(({ key, returning }) => row(key, counts.find(({ is_returning }) => is_returning === returning)?.people ?? 0));
  const total = row(TOTAL, rows.reduce((sum, { sample_n }) => sum + sample_n, 0));
  const table = applySuppression({ dimension: 'group', metric_keys: ['people'], rows, total }, SMALL_SAMPLE_SUPPRESS_N);
  return new Map([...table.rows, ...(table.total ? [table.total] : [])].map((cell) => [cell.row_key, cellOf(cell, 'people')]));
}
