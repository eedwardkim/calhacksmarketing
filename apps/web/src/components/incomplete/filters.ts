import type { StageOption } from './load';

export interface Filters {
  stage: string | null;
  minIdleHours: number | null;
  /** Undefined for every source, null for the people without one. */
  source: string | null | undefined;
}

export const NO_FILTERS: Filters = { stage: null, minIdleHours: null, source: undefined };

export const IDLE_OPTIONS = [
  { value: '', label: 'Any time' },
  { value: '24', label: '24 hours or more' },
  { value: '48', label: '48 hours or more' },
  { value: '72', label: '72 hours or more' },
  { value: '168', label: '7 days or more' },
  { value: '336', label: '14 days or more' },
];

// A bucket key may be any text, so the two choices that are not buckets get values no encoded key can have.
const ANY_SOURCE = '';
const NO_SOURCE = 'null';
export const encodeSource = (source: Filters['source']): string => (source === undefined ? ANY_SOURCE : JSON.stringify(source));
export const decodeSource = (value: string): Filters['source'] => (value === ANY_SOURCE ? undefined : (JSON.parse(value) as string | null));

export const sourceOptions = (buckets: readonly { key: string; name: string }[]) => [
  { value: ANY_SOURCE, label: 'All sources' },
  ...buckets.map(({ key, name }) => ({ value: encodeSource(key), label: name })),
  { value: NO_SOURCE, label: 'Unattributed' },
];

/** The part of the filters that the origin understands. It must not learn about sources. */
export const originFilters = ({ stage, minIdleHours }: Filters) => ({
  ...(stage === null ? {} : { stage_key: stage }),
  ...(minIdleHours === null ? {} : { min_idle_hours: minIdleHours }),
});

/** Body of the list and, with a reason, of the export. */
export const listBody = (programId: string, filters: Filters, more: { cursor?: string; reason?: string } = {}) => ({
  program_id: programId,
  ...originFilters(filters),
  ...(filters.source === undefined ? {} : { source_bucket_key: filters.source }),
  ...more,
});

export function describeFilters({ stage, minIdleHours, source }: Filters, stages: readonly StageOption[], buckets: readonly { key: string; name: string }[]): string {
  return [
    stage === null ? 'every stage' : (stages.find(({ key }) => key === stage)?.label ?? stage),
    minIdleHours === null ? 'idle for any time' : `idle for ${minIdleHours} hours or more`,
    source === undefined ? 'all sources' : source === null ? 'Unattributed' : (buckets.find(({ key }) => key === source)?.name ?? source),
  ].join(' · ');
}
