'use client';

import type { ProgramSettings } from '@waggle/contracts/dtos';
import type { AudienceAgePolicy, PrivacyMode } from '@waggle/contracts/enums';
import { Check, SelectField, TextField } from '@waggle/ui';
import type { ApiClient } from '../../../lib/api-client';
import { EditDialog } from '../form/edit-dialog';
import { optionsOf } from '../form/options';
import { useForm } from '../form/use-form';
import { AGE_POLICY_LABELS } from '../organization/labels';
import {
  COOKIE_MODE_LABELS, cookieModesFor, PRIVACY_MODE_LABELS, type PrivacyFields, privacyFields, privacyModesFor, privacyPatchBody, withAllowedModes,
} from './privacy-form';

interface PrivacyDialogProps {
  api: ApiClient;
  program: ProgramSettings;
  onSaved: (message: string) => Promise<void>;
  onClose: () => void;
}

export function PrivacyDialog({ api, program, onSaved, onClose }: PrivacyDialogProps) {
  const form = useForm(privacyFields(program));
  const { values } = form;
  const choose = (change: Partial<PrivacyFields>) => {
    const next = withAllowedModes({ ...values, ...change });
    form.set('audience_age_policy', next.audience_age_policy);
    form.set('privacy_mode', next.privacy_mode);
    form.set('cookie_mode', next.cookie_mode);
  };
  const save = () =>
    form.submit((current) => privacyPatchBody(program, current), async (body) => {
      await api.call('PATCH', `/api/programs/${program.id}`, { body });
      await onSaved(`The privacy settings of ${program.name} were saved.`);
    });
  return (
    <EditDialog title={`Privacy of ${program.name}`} form={form} submitLabel="Save privacy settings" onSubmit={save} onClose={onClose} freshSignIn>
      <SelectField
        label="Audience" wide options={optionsOf(AGE_POLICY_LABELS)} value={values.audience_age_policy}
        onChange={(event) => choose({ audience_age_policy: event.target.value as AudienceAgePolicy })}
      />
      <SelectField
        label="Privacy mode" value={values.privacy_mode}
        options={privacyModesFor(values.audience_age_policy).map((mode) => ({ value: mode, label: PRIVACY_MODE_LABELS[mode] }))}
        onChange={(event) => choose({ privacy_mode: event.target.value as PrivacyMode })}
      />
      <SelectField
        {...form.text('cookie_mode')} label="Cookies" hint="Only M2 can use cookies."
        options={cookieModesFor(values.privacy_mode).map((mode) => ({ value: mode, label: COOKIE_MODE_LABELS[mode] }))}
      />
      <TextField {...form.text('privacy_policy_version')} label="Privacy policy version (optional)" />
      <TextField {...form.text('privacy_policy_approved_at')} label="Policy approved at in UTC (optional)" type="datetime-local" />
      <div className="wg-wide settings-stack">
        <Check {...form.flag('review_window_active')}>Review window is open</Check>
        <p className="wg-hint">
          While it is open, nobody can read contact data, export it or send reminders. It cannot open while someone holds both reviewer and outreach access.
        </p>
      </div>
      <p className="wg-wide wg-hint">The origin keeps its own copy of the privacy and cookie mode. Change it there as well.</p>
    </EditDialog>
  );
}
