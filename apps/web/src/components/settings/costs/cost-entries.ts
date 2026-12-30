import {
  AllocationModeSchema, CostEntryStatusSchema, type EntryKind, EntryKindSchema, ProvenanceSchema, type ScopeKind, ScopeKindSchema,
} from '@waggle/contracts/enums';
import { z } from 'zod';

const IdSchema = z.string().nullable();

export const CostEntrySchema = z.object({
  id: z.string(),
  scope_kind: ScopeKindSchema,
  source_bucket_id: IdSchema,
  placement_ref_id: IdSchema,
  campaign_id: IdSchema,
  drop_key: z.string().nullable(),
  period_start: z.string(),
  period_end: z.string(),
  entry_kind: EntryKindSchema,
  allocation_mode: AllocationModeSchema,
  replaces_preset: z.boolean(),
  cash_cents: z.int(),
  labor_minutes: z.int(),
  labor_rate_cents_snapshot: z.int().nullable(),
  in_kind_cents: z.int(),
  loaded_cents: z.int(),
  currency: z.string(),
  status: CostEntryStatusSchema,
  provenance: ProvenanceSchema,
  note: z.string().nullable(),
});
export type CostEntry = z.infer<typeof CostEntrySchema>;

const NamedSchema = z.object({ id: z.string(), name: z.string() });
export const BucketListSchema = z.object({ items: z.array(NamedSchema) });
export const CampaignListSchema = BucketListSchema;
export const LinkListSchema = z.object({ items: z.array(z.object({ id: z.string(), label: z.string(), source_bucket_id: z.string() })) });

/** What a cost can belong to. */
export interface CostTargets {
  buckets: z.infer<typeof NamedSchema>[];
  campaigns: z.infer<typeof NamedSchema>[];
  links: { id: string; label: string; source_bucket_id: string }[];
}

export const SCOPE_LABELS: Readonly<Record<ScopeKind, string>> = {
  source_bucket: 'Source bucket',
  placement_ref: 'Link',
  campaign: 'Campaign',
  shared_overhead: 'Shared overhead',
};

export const ENTRY_KIND_LABELS: Readonly<Record<EntryKind, string>> = { preset: 'Preset (planned)', actual: 'Actual (spent)' };

export const targetIdOf = (entry: CostEntry): string | null => entry.source_bucket_id ?? entry.placement_ref_id ?? entry.campaign_id;

/** The choices for one scope. Shared overhead belongs to the whole program, so it has none. */
export function targetsOf(scope: ScopeKind, { buckets, campaigns, links }: CostTargets): { id: string; name: string }[] {
  switch (scope) {
    case 'source_bucket': return buckets;
    case 'campaign': return campaigns;
    case 'placement_ref': return links.map(({ id, label }) => ({ id, name: label }));
    case 'shared_overhead': return [];
  }
}

export function targetName(entry: CostEntry, targets: CostTargets): string {
  const id = targetIdOf(entry);
  if (id === null) return SCOPE_LABELS[entry.scope_kind];
  return targetsOf(entry.scope_kind, targets).find((target) => target.id === id)?.name ?? id;
}

/** Buckets for which nothing is in force, neither for the bucket nor for one of its links. */
export function uncostedBuckets(entries: readonly CostEntry[], { buckets, links }: CostTargets): CostTargets['buckets'] {
  const bucketOfLink = new Map(links.map((link) => [link.id, link.source_bucket_id]));
  const costed = new Set(
    entries
      .filter((entry) => entry.status === 'active')
      .map((entry) => entry.source_bucket_id ?? (entry.placement_ref_id === null ? null : bucketOfLink.get(entry.placement_ref_id))),
  );
  return buckets.filter(({ id }) => !costed.has(id));
}
