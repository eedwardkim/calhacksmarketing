'use client';

import type { ProgramSettings } from '@waggle/contracts/dtos';
import { Check, SelectField, TextField } from '@waggle/ui';
import type { ApiClient } from '../../../lib/api-client';
import { EditDialog } from '../form/edit-dialog';
import { optionsOf } from '../form/options';
import { type FormState, useForm } from '../form/use-form';
import { AGE_POLICY_LABELS, PROGRAM_STATE_LABELS } from './labels';
import { EMPTY_PROGRAM, programCreateBody, type ProgramFields, programFields, programPatchBody } from './program-form';

interface DialogProps {
  api: ApiClient;
  onSaved: (message: string) => Promise<void>;
  onClose: () => void;
}

export function CreateProgramDialog({ api, onSaved, onClose }: DialogProps) {
  const form = useForm(EMPTY_PROGRAM);
  const save = () =>
    form.submit(programCreateBody, async (body) => {
      await api.call('POST', '/api/programs', { body });
      await onSaved(`Program ${body.name} was created. Add its stages next.`);
    });
  return (
    <EditDialog title="New program" form={form} submitLabel="Create program" onSubmit={save} onClose={onClose} freshSignIn>
      <ProgramInputs form={form} />
      <SelectField
        {...form.text('audience_age_policy')}
        label="Audience"
        wide
        options={[{ value: '', label: 'Choose the audience' }, ...optionsOf(AGE_POLICY_LABELS)]}
        hint="New programs start with privacy mode M0 and cookies off. Change that later under Privacy, Retention & Audit."
      />
    </EditDialog>
  );
}

export function EditProgramDialog({ api, program, onSaved, onClose }: DialogProps & { program: ProgramSettings }) {
  const form = useForm(programFields(program));
  const save = () =>
    form.submit((values) => programPatchBody(program, values), async (body) => {
      await api.call('PATCH', `/api/programs/${program.id}`, { body });
      await onSaved(`Program ${body.name ?? program.name} was saved.`);
    });
  return (
    <EditDialog title={`Edit program ${program.name}`} form={form} submitLabel="Save program" onSubmit={save} onClose={onClose}>
      <ProgramInputs form={form} />
    </EditDialog>
  );
}

function ProgramInputs({ form }: { form: Pick<FormState<ProgramFields>, 'text' | 'flag'> }) {
  return (
    <>
      <TextField {...form.text('name')} label="Name" />
      <TextField {...form.text('slug')} label="Slug" mono hint="Fixed once a link is published or an event has arrived." />
      <TextField {...form.text('timezone')} label="Time zone" hint="Days in reports start at midnight in this zone." />
      <TextField {...form.text('currency')} label="Currency" maxLength={3} hint="Every cost of the program uses it." />
      <TextField
        {...form.text('default_labor_rate')} label="Labor rate per hour (optional)" inputMode="decimal"
        hint="Empty means labor has no price, not a price of zero."
      />
      <TextField {...form.text('series_key')} label="Series key (optional)" hint="The same key links the editions of a recurring program." />
      <SelectField {...form.text('current_state')} label="State" options={optionsOf(PROGRAM_STATE_LABELS)} />
      <TextField
        {...form.text('program_end_at')} label="Program end in UTC (optional)" type="datetime-local" hint="Retention periods count from this moment."
      />
      <fieldset className="settings-group wg-wide">
        <legend className="wg-legend">Rules</legend>
        <Check {...form.flag('allow_bare_fallback')}>Accept links without a signature</Check>
        <Check {...form.flag('decision_blindness_enabled')}>Keep decisions hidden from marketing</Check>
      </fieldset>
    </>
  );
}
