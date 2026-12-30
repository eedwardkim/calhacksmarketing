'use client';

import type { TagDimension } from '@waggle/contracts/enums';
import { SelectField, TextField } from '@waggle/ui';
import type { ApiClient } from '../../../lib/api-client';
import { EditDialog } from '../form/edit-dialog';
import { optionsOf } from '../form/options';
import { useForm } from '../form/use-form';
import { type Tag, TAG_STATUS_LABELS, tagCreateBody, tagPatchBody } from './tag-form';

interface DialogProps {
  api: ApiClient;
  onSaved: (message: string) => Promise<void>;
  onClose: () => void;
}

export function CreateTagDialog({ api, programId, dimension, onSaved, onClose }: DialogProps & { programId: string; dimension: TagDimension }) {
  const form = useForm({ label: '', slug: '' });
  const save = () =>
    form.submit((values) => tagCreateBody(programId, dimension, values), async (body) => {
      await api.call('POST', '/api/tags', { body });
      await onSaved(`Tag ${body.label} was created.`);
    });
  return (
    <EditDialog title={`New ${dimension} tag`} form={form} submitLabel="Create tag" onSubmit={save} onClose={onClose}>
      <TextField {...form.text('label')} label="Label" />
      <TextField {...form.text('slug')} label="Slug" mono hint="Part of the history of every link that uses the tag, so it cannot change later." />
    </EditDialog>
  );
}

export function EditTagDialog({ api, tag, onSaved, onClose }: DialogProps & { tag: Tag }) {
  const form = useForm({ label: tag.label, status: tag.status });
  const save = () =>
    form.submit((values) => tagPatchBody(tag, values), async (body) => {
      await api.call('PATCH', `/api/tags/${tag.id}`, { body });
      await onSaved(`Tag ${body.label ?? tag.label} was saved.`);
    });
  return (
    <EditDialog title={`Edit tag ${tag.label}`} form={form} submitLabel="Save tag" onSubmit={save} onClose={onClose}>
      <TextField {...form.text('label')} label="Label" />
      <SelectField
        {...form.text('status')} label="Status" options={optionsOf(TAG_STATUS_LABELS)} hint="New links cannot use a deprecated tag. Links that have it keep it."
      />
      <p className="wg-wide wg-hint">The slug {tag.slug} is fixed. For another slug, create a new tag and deprecate this one.</p>
    </EditDialog>
  );
}
