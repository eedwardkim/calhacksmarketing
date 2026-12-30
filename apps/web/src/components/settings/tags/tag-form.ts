import { type TagDimension, TagDimensionSchema, type TagStatus, TagStatusSchema } from '@waggle/contracts/enums';
import { z } from 'zod';
import { changesOf, createChecks, type FormResult } from '../form/checks';
import { LABEL_ERROR, readLabel } from '../form/text';

export const TagSchema = z.object({ id: z.string(), dimension: TagDimensionSchema, slug: z.string(), label: z.string(), status: TagStatusSchema });
export type Tag = z.infer<typeof TagSchema>;

export const TAG_STATUS_LABELS: Readonly<Record<TagStatus, string>> = { active: 'Active', deprecated: 'Deprecated' };

const SLUG = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function tagCreateBody(programId: string, dimension: TagDimension, values: { label: string; slug: string }) {
  const { need, result } = createChecks();
  const slug = values.slug.trim();
  return result({
    program_id: programId,
    dimension,
    label: need('label', readLabel(values.label), LABEL_ERROR),
    slug: need('slug', SLUG.test(slug) ? slug : undefined, 'Use lowercase letters and digits, with single dashes between them, up to 64 characters.'),
  });
}

export function tagPatchBody(tag: Tag, values: { label: string; status: TagStatus }): FormResult<Partial<Tag>> {
  const { need, result } = createChecks();
  return changesOf(tag, result({ label: need('label', readLabel(values.label), LABEL_ERROR), status: values.status }));
}
