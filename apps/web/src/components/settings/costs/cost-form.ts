import type { AllocationMode, EntryKind, ScopeKind } from '@waggle/contracts/enums';
import { CalendarDaySchema } from '@waggle/contracts/primitives';
import { createChecks } from '../form/checks';
import { centsToInput, parseCents } from '../form/money';
import { LABEL_ERROR, MONEY_ERROR, readCount, readOptionalLabel } from '../form/text';
import { type CostEntry, targetIdOf } from './cost-entries';

/** What a person may say about a figure. The other provenances come from connectors. */
const ENTERED_PROVENANCES = ['client_supplied', 'first_party', 'estimated'] as const;
type EnteredProvenance = (typeof ENTERED_PROVENANCES)[number];

export const ENTERED_PROVENANCE_LABELS: Readonly<Record<EnteredProvenance, string>> = {
  client_supplied: 'Supplied by your team',
  first_party: 'Own records, such as an invoice',
  estimated: 'Estimate',
};

export const ALLOCATION_LABELS: Readonly<Record<AllocationMode, string>> = {
  additive: 'Adds to the preset',
  carve_out: 'Is part of the preset',
};

export interface CostFields {
  scope_kind: ScopeKind;
  target_id: string;
  drop_key: string;
  entry_kind: EntryKind;
  period_start: string;
  period_end: string;
  cash: string;
  labor_minutes: string;
  labor_rate: string;
  in_kind: string;
  allocation_mode: AllocationMode;
  replaces_preset: boolean;
  provenance: EnteredProvenance;
  note: string;
}

export const EMPTY_COST: CostFields = {
  scope_kind: 'source_bucket', target_id: '', drop_key: '', entry_kind: 'preset', period_start: '', period_end: '', cash: '', labor_minutes: '',
  labor_rate: '', in_kind: '', allocation_mode: 'additive', replaces_preset: false, provenance: 'client_supplied', note: '',
};

/** Prefills a replacement: the same item, kind and period is what makes the new entry replace the old one. */
export const costFields = (entry: CostEntry): CostFields => ({
  scope_kind: entry.scope_kind,
  target_id: targetIdOf(entry) ?? '',
  drop_key: entry.drop_key ?? '',
  entry_kind: entry.entry_kind,
  period_start: entry.period_start,
  period_end: entry.period_end,
  cash: centsToInput(entry.cash_cents),
  labor_minutes: String(entry.labor_minutes),
  labor_rate: centsToInput(entry.labor_rate_cents_snapshot),
  in_kind: centsToInput(entry.in_kind_cents),
  allocation_mode: entry.allocation_mode,
  replaces_preset: entry.replaces_preset,
  provenance: ENTERED_PROVENANCES.find((provenance) => provenance === entry.provenance) ?? 'client_supplied',
  note: entry.note ?? '',
});

/** Only the actual of a link can meet a preset, which is the one of its source bucket. */
export const meetsPreset = ({ scope_kind, entry_kind }: Pick<CostFields, 'scope_kind' | 'entry_kind'>): boolean =>
  scope_kind === 'placement_ref' && entry_kind === 'actual';

const TARGET_FIELDS = { source_bucket: 'source_bucket_id', placement_ref: 'placement_ref_id', campaign: 'campaign_id' } as const;

/** Optional fields that are empty stay out of the body, so the API applies its own rule and nobody states a zero. */
export function costBody(programId: string, values: CostFields) {
  const { need, result } = createChecks();
  const { scope_kind, entry_kind, provenance } = values;
  const cash = parseCents(values.cash);
  const laborMinutes = need('labor_minutes', readCount(values.labor_minutes), 'Enter whole minutes.');
  const laborRate = need('labor_rate', parseCents(values.labor_rate), MONEY_ERROR);
  const inKind = need('in_kind', parseCents(values.in_kind), MONEY_ERROR);
  const dropKey = need('drop_key', readOptionalLabel(values.drop_key), LABEL_ERROR);
  if (scope_kind === 'shared_overhead' && dropKey === null) need('drop_key', undefined, 'Shared overhead needs a drop key.');
  const start = need('period_start', CalendarDaySchema.safeParse(values.period_start).data, 'Enter the first day.');
  const end = need('period_end', CalendarDaySchema.safeParse(values.period_end).data, 'Enter the last day.');
  if (start && end && end < start) need('period_end', undefined, 'The last day must not be before the first day.');
  const note = values.note.trim();

  return result({
    program_id: programId,
    scope_kind,
    ...(scope_kind !== 'shared_overhead' && {
      [TARGET_FIELDS[scope_kind]]: need('target_id', values.target_id || undefined, 'Choose what the cost belongs to.'),
    }),
    ...(dropKey !== null && { drop_key: dropKey }),
    entry_kind,
    period_start: start,
    period_end: end,
    cash_cents: need('cash', cash ?? undefined, cash === null ? 'Enter an amount. Enter 0 only if nothing was paid.' : MONEY_ERROR),
    ...(laborMinutes !== null && { labor_minutes: laborMinutes }),
    ...(laborRate !== null && { labor_rate_cents: laborRate }),
    ...(inKind !== null && { in_kind_cents: inKind }),
    ...(meetsPreset(values) && { allocation_mode: values.allocation_mode, replaces_preset: values.replaces_preset }),
    provenance,
    ...(note !== '' && { note }),
  });
}

/** Says what happened to earlier entries, because a new one can replace several. */
export function recordedMessage(supersededCount: number): string {
  if (supersededCount === 0) return 'The cost was recorded. It replaced no earlier entry.';
  if (supersededCount === 1) return 'The cost was recorded. It replaced 1 earlier entry, which stays in the history.';
  return `The cost was recorded. It replaced ${supersededCount} earlier entries, which stay in the history.`;
}
