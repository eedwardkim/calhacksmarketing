'use client';

import type { ScopeKind } from '@waggle/contracts/enums';
import { Check, SelectField, TextAreaField, TextField } from '@waggle/ui';
import { z } from 'zod';
import type { ApiClient } from '../../../lib/api-client';
import { EditDialog } from '../form/edit-dialog';
import { optionsOf } from '../form/options';
import { useForm } from '../form/use-form';
import type { SettingsProgram } from '../types';
import { type CostEntry, type CostTargets, ENTRY_KIND_LABELS, SCOPE_LABELS, targetName, targetsOf } from './cost-entries';
import { ALLOCATION_LABELS, costBody, costFields, EMPTY_COST, ENTERED_PROVENANCE_LABELS, meetsPreset, recordedMessage } from './cost-form';

const RecordedSchema = z.object({ superseded_ids: z.array(z.string()), subset_period_warning: z.boolean() });

interface CostDialogProps {
  api: ApiClient;
  program: SettingsProgram;
  targets: CostTargets;
  /** The entry that the new one is meant to replace, or null. */
  replaces: CostEntry | null;
  onSaved: (message: string, subsetPeriod: boolean) => Promise<void>;
  onClose: () => void;
}

export function CostDialog({ api, program, targets, replaces, onSaved, onClose }: CostDialogProps) {
  const form = useForm(replaces ? costFields(replaces) : EMPTY_COST);
  const { values } = form;
  const choices = targetsOf(values.scope_kind, targets);
  const save = () =>
    form.submit((current) => costBody(program.id, current), async (body) => {
      const { superseded_ids, subset_period_warning } = await api.call('POST', '/api/costs', { body, schema: RecordedSchema });
      await onSaved(recordedMessage(superseded_ids.length), subset_period_warning);
    });
  return (
    <EditDialog
      title={replaces ? `Replace cost of ${targetName(replaces, targets)}` : 'Record a cost'}
      form={form} submitLabel="Record cost" onSubmit={save} onClose={onClose}
    >
      <p className="wg-wide wg-secondary">
        {replaces
          ? 'This records a new entry. It replaces the old one as long as item, drop key, kind and period stay the same.'
          : 'An entry for the same item, drop key, kind and period replaces the one before it.'}
      </p>
      <SelectField
        label="Belongs to" options={optionsOf(SCOPE_LABELS)} value={values.scope_kind}
        onChange={(event) => {
          form.set('scope_kind', event.target.value as ScopeKind);
          form.set('target_id', '');
        }}
      />
      {values.scope_kind === 'shared_overhead' ? null : (
        <SelectField
          {...form.text('target_id')}
          label={SCOPE_LABELS[values.scope_kind]}
          options={[
            { value: '', label: choices.length === 0 ? 'None exist yet' : 'Choose one' },
            ...choices.map(({ id, name }) => ({ value: id, label: name })),
          ]}
        />
      )}
      <TextField
        {...form.text('drop_key')}
        label={values.scope_kind === 'shared_overhead' ? 'Drop key' : 'Drop key (optional)'}
        hint="Names one push, such as posters-week-1. Costs meet a preset only under the same drop key."
      />
      <SelectField {...form.text('entry_kind')} label="Kind" options={optionsOf(ENTRY_KIND_LABELS)} />
      <TextField {...form.text('period_start')} label="First day" type="date" />
      <TextField {...form.text('period_end')} label="Last day" type="date" />
      <TextField {...form.text('cash')} label={`Cash (${program.currency})`} inputMode="decimal" hint="Required. 0 means it cost nothing." />
      <TextField {...form.text('in_kind')} label={`In-kind value (${program.currency}, optional)`} inputMode="decimal" />
      <TextField {...form.text('labor_minutes')} label="Labor in minutes (optional)" inputMode="numeric" />
      <TextField
        {...form.text('labor_rate')} label={`Labor per hour (${program.currency}, optional)`} inputMode="decimal"
        hint="Empty uses the rate of the program."
      />
      {meetsPreset(values) ? (
        <>
          <SelectField {...form.text('allocation_mode')} label="Next to the preset of its source bucket" options={optionsOf(ALLOCATION_LABELS)} />
          <Check {...form.flag('replaces_preset')}>Replaces that preset completely</Check>
        </>
      ) : null}
      <SelectField {...form.text('provenance')} label="Where the figure comes from" options={optionsOf(ENTERED_PROVENANCE_LABELS)} />
      <TextAreaField {...form.text('note')} label="Note (optional)" wide maxLength={2000} hint="Do not enter names or contact details." />
    </EditDialog>
  );
}
