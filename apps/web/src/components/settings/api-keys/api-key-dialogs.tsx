'use client';

import type { ConnectionSettings } from '@waggle/contracts/dtos';
import { Banner, Button, Modal, SelectField, TextField } from '@waggle/ui';
import { z } from 'zod';
import type { ApiClient } from '../../../lib/api-client';
import { programOptions } from '../connections/connection-dialogs';
import { EditDialog } from '../form/edit-dialog';
import { optionsOf } from '../form/options';
import { useForm } from '../form/use-form';
import type { SettingsProgram } from '../types';
import { apiKeyBody, type ApiKeyFields, SCOPE_LABELS } from './api-key-form';

const CreatedSchema = z.object({ token: z.string(), signing_secret: z.string() });
export type NewKey = z.infer<typeof CreatedSchema>;

interface CreateApiKeyDialogProps {
  api: ApiClient;
  programs: readonly SettingsProgram[];
  connections: readonly ConnectionSettings[];
  onCreated: (key: NewKey) => Promise<void>;
  onClose: () => void;
}

export function CreateApiKeyDialog({ api, programs, connections, onCreated, onClose }: CreateApiKeyDialogProps) {
  const form = useForm<ApiKeyFields>({ scope: 'ingest', program_id: '', connector_id: '', expires_at: '' });
  const usable = connections.filter(({ status }) => status !== 'disabled');
  const save = () =>
    form.submit((values) => apiKeyBody(values, Date.now()), async (body) => {
      await onCreated(await api.call('POST', '/api/settings/api-keys', { body, schema: CreatedSchema }));
    });
  return (
    <EditDialog title="New API key" form={form} submitLabel="Create key" onSubmit={save} onClose={onClose} freshSignIn>
      <SelectField {...form.text('scope')} label="Purpose" options={optionsOf(SCOPE_LABELS)} hint="One key serves one purpose." />
      <SelectField {...form.text('program_id')} label="Program" options={programOptions(programs, 'Every program')} />
      <SelectField
        {...form.text('connector_id')}
        label={form.values.scope === 'ingest' ? 'Connection' : 'Connection (optional)'}
        options={[{ value: '', label: 'None' }, ...usable.map(({ id, display_name }) => ({ value: id, label: display_name }))]}
      />
      <TextField {...form.text('expires_at')} label="Expires in UTC (optional)" type="datetime-local" hint="Empty means that it works until you revoke it." />
    </EditDialog>
  );
}

/** The API returns both values once. Closing this drops them, and nothing else ever holds them. */
export function NewKeyDialog({ created, onClose }: { created: NewKey; onClose: () => void }) {
  return (
    <Modal title="Save this key now" onClose={onClose}>
      <div className="settings-dialog">
        <Banner tone="stale">
          <p>These two values are not shown again.</p>
          <p className="wg-secondary">
            Copy both into the secret store of your origin before you close this. If you lose them, revoke the key and create a new one.
          </p>
        </Banner>
        <TextField label="Token" mono readOnly value={created.token} onFocus={(event) => event.target.select()} />
        <TextField label="Signing secret" mono readOnly value={created.signing_secret} onFocus={(event) => event.target.select()} />
        <div className="wg-actions"><Button variant="primary" onClick={onClose}>I have saved both values</Button></div>
      </div>
    </Modal>
  );
}
