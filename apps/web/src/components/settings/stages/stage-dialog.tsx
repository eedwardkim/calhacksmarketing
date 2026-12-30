'use client';

import { Check, SelectField, TextField } from '@waggle/ui';
import type { ApiClient } from '../../../lib/api-client';
import { EditDialog } from '../form/edit-dialog';
import { optionsOf } from '../form/options';
import { useForm } from '../form/use-form';
import { SectionList } from './section-fields';
import { newStage, type Stage, STAGE_FLAGS, STAGE_KIND_LABELS, stageCreateBody, stageFields, stagePatchBody } from './stage-form';

interface StageDialogProps {
  api: ApiClient;
  programId: string;
  /** Null for a new stage. */
  stage: Stage | null;
  position: number;
  /** Creating a second primary goal is refused. Editing a stage moves the goal to it. */
  goalTaken: boolean;
  onSaved: (message: string) => Promise<void>;
  onClose: () => void;
}

export function StageDialog({ api, programId, stage, position, goalTaken, onSaved, onClose }: StageDialogProps) {
  const form = useForm(stage ? stageFields(stage) : newStage(position));
  const save = () =>
    stage
      ? form.submit((values) => stagePatchBody(stage, values), async (body) => {
          await api.call('PATCH', `/api/stages/${stage.id}`, { body });
          await onSaved(`Stage ${body.label ?? stage.label} was saved.`);
        })
      : form.submit((values) => stageCreateBody(programId, values), async (body) => {
          await api.call('POST', '/api/stages', { body });
          await onSaved(`Stage ${body.label} was created.`);
        });
  const { values } = form;
  const goalFixed = stage === null && goalTaken;
  return (
    <EditDialog
      title={stage ? `Edit stage ${stage.label}` : 'New stage'} form={form} submitLabel={stage ? 'Save stage' : 'Create stage'}
      onSubmit={save} onClose={onClose}
    >
      <TextField {...form.text('label')} label="Label" />
      <TextField {...form.text('key')} label="Key" mono hint="The origin sends this key with every event. Fixed once someone has entered the stage." />
      <SelectField {...form.text('stage_kind')} label="Kind" options={optionsOf(STAGE_KIND_LABELS)} />
      <TextField {...form.text('position')} label="Position" inputMode="numeric" hint="Stages are listed from the lowest to the highest." />
      <fieldset className="settings-group wg-wide">
        <legend className="wg-legend">Behavior</legend>
        {STAGE_FLAGS.map(({ name, label }) => (
          <Check key={name} {...form.flag(name)} disabled={goalFixed && name === 'is_primary_goal'}>{label}</Check>
        ))}
      </fieldset>
      <p className="wg-wide wg-hint">
        {goalFixed
          ? 'This program already has a primary goal. Create the stage first, then edit it to move the goal.'
          : 'A program has one primary goal, so choosing this stage replaces the current one.'}
        {' '}Repeatable and hidden stages need a connection that supports them.
      </p>
      {values.supports_section_progress ? (
        <SectionList sections={values.sections} errors={form.errors} onChange={(sections) => form.set('sections', sections)} />
      ) : stage && stage.sections.length > 0 ? (
        <p className="wg-wide">Saving without section progress removes the {stage.sections.length} sections of this stage.</p>
      ) : null}
    </EditDialog>
  );
}
