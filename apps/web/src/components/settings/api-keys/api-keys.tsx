'use client';

import { type ApiKeySettings, ApiKeySettingsSchema, type ConnectionSettings } from '@waggle/contracts/dtos';
import { Button, Empty, formatTimestamp, Section, Status, Table } from '@waggle/ui';
import { useCallback, useState } from 'react';
import { z } from 'zod';
import type { ApiClient } from '../../../lib/api-client';
import { programNameOf } from '../connections/connection-list';
import { ConfirmDialog } from '../form/confirm-dialog';
import { Loaded } from '../load/loaded';
import { Notice } from '../load/notice';
import { useLoad } from '../load/use-load';
import type { SettingsProgram } from '../types';
import { CreateApiKeyDialog, type NewKey, NewKeyDialog } from './api-key-dialogs';
import { type KeyState, keyState, SCOPE_LABELS } from './api-key-form';

const KeyListSchema = z.object({ items: z.array(ApiKeySettingsSchema) });

type Dialog = { kind: 'create' } | { kind: 'created'; key: NewKey } | { kind: 'revoke'; key: ApiKeySettings } | null;

interface ApiKeysProps {
  api: ApiClient;
  programs: readonly SettingsProgram[];
  connections: readonly ConnectionSettings[];
}

export function ApiKeys({ api, programs, connections }: ApiKeysProps) {
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState('');
  const list = useLoad(
    useCallback(async (signal: AbortSignal) => (await api.call('GET', '/api/settings/api-keys', { schema: KeyListSchema, signal })).items, [api]),
  );
  return (
    <Section title="API keys">
      <p className="wg-secondary">Servers use a key to send events or read data. A key that was shown once cannot be read again.</p>
      <div className="wg-actions"><Button onClick={() => setDialog({ kind: 'create' })}>New API key</Button></div>
      <Notice message={notice} />
      <Loaded state={list} what="API keys">
        {(keys) =>
          keys.length === 0
            ? <Empty>No API keys yet. Create a connection first, then a key that sends its events.</Empty>
            : <KeyTable keys={keys} programs={programs} connections={connections} onRevoke={(key) => setDialog({ kind: 'revoke', key })} />
        }
      </Loaded>
      {dialog?.kind === 'create' ? (
        <CreateApiKeyDialog
          api={api}
          programs={programs}
          connections={connections}
          onCreated={async (key) => {
            setDialog({ kind: 'created', key }); // before the list, which could fail: the values exist only here
            await list.reload();
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'created' ? <NewKeyDialog created={dialog.key} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'revoke' ? (
        <ConfirmDialog
          title={`Revoke API key ${dialog.key.key_prefix}?`}
          confirmLabel="Revoke key"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await api.call('DELETE', `/api/settings/api-keys/${dialog.key.id}`);
            await list.reload();
            setDialog(null);
            setNotice(`API key ${dialog.key.key_prefix} was revoked.`);
          }}
        >
          <p>Every request with this key fails from now on. This cannot be undone.</p>
          <p className="wg-hint">Revoking needs a sign-in from the last 5 minutes.</p>
        </ConfirmDialog>
      ) : null}
    </Section>
  );
}

const STATES: Readonly<Record<KeyState, { label: string; tone: 'measured' | 'stale' | 'unavailable' }>> = {
  active: { label: 'Active', tone: 'measured' },
  expired: { label: 'Expired', tone: 'stale' },
  revoked: { label: 'Revoked', tone: 'unavailable' },
};

interface KeyTableProps {
  keys: readonly ApiKeySettings[];
  programs: readonly SettingsProgram[];
  connections: readonly ConnectionSettings[];
  onRevoke: (key: ApiKeySettings) => void;
}

export function KeyTable({ keys, programs, connections, onRevoke }: KeyTableProps) {
  const now = Date.now();
  return (
    <Table
      label="API keys"
      columns={[
        { key: 'key', label: 'Key' }, { key: 'purpose', label: 'Purpose' }, { key: 'program', label: 'Program' }, { key: 'connection', label: 'Connection' },
        { key: 'created', label: 'Created' }, { key: 'expires', label: 'Expires' }, { key: 'status', label: 'Status' },
        { key: 'actions', label: 'Actions', srOnly: true },
      ]}
    >
      {keys.map((key) => {
        const state = keyState(key, now);
        return (
          <tr key={key.id}>
            <th scope="row"><span className="wg-mono">{key.key_prefix}…{key.last_four}</span></th>
            <td>{SCOPE_LABELS[key.scope]}</td>
            <td>{key.program_id === null ? 'Every program' : programNameOf(key.program_id, programs)}</td>
            <td>{key.connector_id === null ? 'None' : (connections.find(({ id }) => id === key.connector_id)?.display_name ?? key.connector_id)}</td>
            <td><span className="wg-mono">{formatTimestamp(key.created_at, 'UTC')}</span></td>
            <td>{key.expires_at === null ? 'Never' : <span className="wg-mono">{formatTimestamp(key.expires_at, 'UTC')}</span>}</td>
            <td><Status tone={STATES[state].tone}>{STATES[state].label}</Status></td>
            <td>{state === 'revoked' ? null : <Button onClick={() => onRevoke(key)}>Revoke<span className="wg-sr"> {key.key_prefix}</span></Button>}</td>
          </tr>
        );
      })}
    </Table>
  );
}
