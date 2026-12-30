'use client';

import type { ConnectionSettings } from '@waggle/contracts/dtos';
import { Check, SelectField, type SelectOption, TextAreaField, TextField } from '@waggle/ui';
import type { ApiClient } from '../../../lib/api-client';
import { EditDialog } from '../form/edit-dialog';
import { type FormState, useForm } from '../form/use-form';
import { AGE_POLICY_LABELS } from '../organization/labels';
import type { ConnectorType, SettingsProgram } from '../types';
import {
  CONNECTION_STATUS_LABELS, connectionCreateBody, type ConnectionFields, connectionPatchBody, type EditConnectionFields, type NewConnectionFields,
  secretBody,
} from './connection-form';
import { CAPABILITY_FLAGS, capabilityBody, capabilityFields, capabilityLimits } from './manifest';

interface DialogProps {
  api: ApiClient;
  onSaved: (message: string) => Promise<void>;
  onClose: () => void;
}

export const programOptions = (programs: readonly SettingsProgram[], everything: string): SelectOption[] => [
  { value: '', label: everything },
  ...programs.map(({ id, name }) => ({ value: id, label: name })),
];

interface CreateConnectionDialogProps extends DialogProps {
  types: readonly ConnectorType[];
  programs: readonly SettingsProgram[];
}

export function CreateConnectionDialog({ api, types, programs, onSaved, onClose }: CreateConnectionDialogProps) {
  const form = useForm<NewConnectionFields>({ connector_type: '', display_name: '', program_id: '', config: '' });
  const save = () =>
    form.submit(connectionCreateBody, async (body) => {
      await api.call('POST', '/api/settings/connections', { body });
      await onSaved(`Connection ${body.display_name} was created. Open it to add its secrets, then test and activate it.`);
    });
  return (
    <EditDialog title="New connection" form={form} submitLabel="Create connection" onSubmit={save} onClose={onClose} freshSignIn>
      <SelectField
        {...form.text('connector_type')}
        label="Connector type"
        options={[
          { value: '', label: 'Choose a type' },
          ...types.map(({ type, deliveryOnly }) => ({ value: type, label: deliveryOnly ? `${type} (delivery events only)` : type })),
        ]}
        hint="The connection starts with everything its type offers. Switch off what you do not want afterwards."
      />
      <ConnectionInputs
        form={form} programs={programs}
        configHint='A JSON object, such as {"base_url": "https://origin.example.invalid"}. Never put a credential here.'
      />
    </EditDialog>
  );
}

interface EditConnectionDialogProps extends DialogProps {
  connection: ConnectionSettings;
  programs: readonly SettingsProgram[];
}

export function EditConnectionDialog({ api, connection, programs, onSaved, onClose }: EditConnectionDialogProps) {
  const form = useForm<EditConnectionFields>({ display_name: connection.display_name, program_id: connection.program_id ?? '', config: '', status: '' });
  const save = () =>
    form.submit((values) => connectionPatchBody(connection, values), async (body) => {
      await api.call('PATCH', `/api/settings/connections/${connection.id}`, { body });
      await onSaved(`Connection ${body.display_name ?? connection.display_name} was saved.`);
    });
  return (
    <EditDialog title={`Edit connection ${connection.display_name}`} form={form} submitLabel="Save connection" onSubmit={save} onClose={onClose} freshSignIn>
      <SelectField
        {...form.text('status')}
        label="Status"
        options={[
          { value: '', label: `Leave as it is (${CONNECTION_STATUS_LABELS[connection.status]})` },
          { value: 'active', label: CONNECTION_STATUS_LABELS.active },
          { value: 'disabled', label: CONNECTION_STATUS_LABELS.disabled },
        ]}
      />
      <ConnectionInputs
        form={form} programs={programs}
        configHint="The stored configuration is not shown. Enter a JSON object with only the names to change. The value null removes a name."
      />
    </EditDialog>
  );
}

interface ConnectionInputsProps {
  form: Pick<FormState<ConnectionFields>, 'text'>;
  programs: readonly SettingsProgram[];
  configHint: string;
}

function ConnectionInputs({ form, programs, configHint }: ConnectionInputsProps) {
  return (
    <>
      <TextField {...form.text('display_name')} label="Name" />
      <SelectField
        {...form.text('program_id')} label="Program" options={programOptions(programs, 'Whole organization')}
        hint="Short links, arrivals and delivery events need one program."
      />
      <TextAreaField {...form.text('config')} label="Configuration (optional)" wide spellCheck={false} hint={configHint} />
    </>
  );
}

interface CapabilityDialogProps extends DialogProps {
  connection: ConnectionSettings;
  registered: ConnectorType | undefined;
}

export function CapabilityDialog({ api, connection, registered, onSaved, onClose }: CapabilityDialogProps) {
  const form = useForm(capabilityFields(connection, registered));
  const { offered, agePolicies } = capabilityLimits(registered);
  const save = () =>
    form.submit((values) => capabilityBody(connection, registered, values), async (body) => {
      await api.call('PATCH', `/api/settings/connections/${connection.id}`, { body });
      await onSaved(`The capabilities of ${connection.display_name} were saved.`);
    });
  return (
    <EditDialog title={`Capabilities of ${connection.display_name}`} form={form} submitLabel="Save capabilities" onSubmit={save} onClose={onClose} freshSignIn>
      <p className="wg-wide wg-secondary">
        {registered?.deliveryOnly
          ? 'This type only receives delivery events, so every capability stays off.'
          : 'You can switch off what this connector type offers, but not add to it. What it does not offer cannot be selected.'}
      </p>
      <fieldset className="settings-group wg-wide">
        <legend className="wg-legend">Capabilities</legend>
        {CAPABILITY_FLAGS.map(({ name, label }) => (
          // Something that is on without being offered has to be switched off before anything can be saved.
          <Check key={name} {...form.flag(name)} disabled={!offered.has(name) && !form.values[name]}>{label}</Check>
        ))}
      </fieldset>
      <SelectField
        {...form.text('audience_age_policy')}
        label="Audience"
        wide
        options={agePolicies.map((policy) => ({ value: policy, label: AGE_POLICY_LABELS[policy] }))}
        hint="Under 18 locks the program to privacy mode M0 with cookies off."
      />
    </EditDialog>
  );
}

interface SecretDialogProps extends DialogProps {
  connection: ConnectionSettings;
  /** The secret to replace, or null for a new one. */
  secretName: string | null;
}

/** The value lives in this form only and goes with it. The API answers with the last four characters. */
export function SecretDialog({ api, connection, secretName, onSaved, onClose }: SecretDialogProps) {
  const form = useForm({ secret_name: secretName ?? '', value: '' });
  const save = () =>
    form.submit(secretBody, async (body) => {
      await api.call('PUT', `/api/settings/connections/${connection.id}/secrets`, { body });
      await onSaved(`Secret ${body.secret_name} was stored. Test the connection to check it.`);
    });
  return (
    <EditDialog
      title={secretName ? `Replace secret ${secretName}` : 'Add a secret'} form={form} submitLabel="Store secret"
      onSubmit={save} onClose={onClose} freshSignIn
    >
      <TextField
        {...form.text('secret_name')} label="Secret name" mono readOnly={secretName !== null} hint="The name the connector looks for, such as api_key."
      />
      <TextField
        {...form.text('value')} label="Value" type="password" autoComplete="new-password"
        hint="Stored encrypted. Only its last four characters are ever shown again."
      />
    </EditDialog>
  );
}
