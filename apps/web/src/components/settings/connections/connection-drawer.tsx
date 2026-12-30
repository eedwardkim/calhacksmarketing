'use client';

import type { ConnectionSettings } from '@waggle/contracts/dtos';
import { Banner, Button, Drawer, Empty, Facts, formatTimestamp, Table, type TableColumn, Unavailable } from '@waggle/ui';
import { useState } from 'react';
import type { ApiClient } from '../../../lib/api-client';
import { ConfirmDialog } from '../form/confirm-dialog';
import { Notice } from '../load/notice';
import type { ConnectorType, SettingsProgram } from '../types';
import { CapabilityDialog, EditConnectionDialog, SecretDialog } from './connection-dialogs';
import { ConnectionStatusText, programNameOf } from './connection-list';
import { ConnectionTest } from './connection-test';
import { DAMAGED_MANIFEST } from './manifest';
import { ManifestTable } from './manifest-table';

interface ConnectionDrawerProps {
  api: ApiClient;
  connection: ConnectionSettings;
  registered: ConnectorType | undefined;
  programs: readonly SettingsProgram[];
  onChange: (connection: ConnectionSettings) => void;
  reload: () => Promise<void>;
  onDeleted: (message: string) => Promise<void>;
  onClose: () => void;
}

const SECRET_COLUMNS: TableColumn[] = [
  { key: 'name', label: 'Name' },
  { key: 'ending', label: 'Ends with' },
  { key: 'stored', label: 'Stored' },
  { key: 'actions', label: 'Actions', srOnly: true },
];

type Dialog = { kind: 'edit' | 'capabilities' | 'delete' } | { kind: 'secret'; name: string | null } | null;

export function ConnectionDrawer({ api, connection, registered, programs, onChange, reload, onDeleted, onClose }: ConnectionDrawerProps) {
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = () => setDialog(null);
  const [notice, setNotice] = useState('');
  const saved = async (message: string) => {
    await reload();
    close();
    setNotice(message);
  };
  const { display_name, secrets, last_test_at, last_sync_at } = connection;
  // The dialogs are siblings: inside the drawer, their Escape key would close the drawer as well.
  return (
    <>
      <Drawer title={display_name} onClose={onClose}>
        <div className="settings-dialog">
          <Notice message={notice} />
          {connection.last_error_class === DAMAGED_MANIFEST ? (
            <Banner tone="error">
              <p>The stored capabilities are damaged, so this connection can do nothing.</p>
              <p className="wg-secondary">Open Edit capabilities and save them again.</p>
            </Banner>
          ) : null}
          <Facts
            items={[
              ['Status', <ConnectionStatusText key="status" status={connection.status} />],
              ['Connector type', <span key="type" className="wg-mono">{connection.connector_type}</span>],
              ['Program', programNameOf(connection.program_id, programs)],
              ['Last test', last_test_at === null ? <Unavailable key="test" reason="No test has finished" /> : formatTimestamp(last_test_at, 'UTC')],
              ['Last sync', last_sync_at === null ? <Unavailable key="sync" reason="Never synced" /> : formatTimestamp(last_sync_at, 'UTC')],
            ]}
          />
          <div className="wg-actions">
            <Button onClick={() => setDialog({ kind: 'edit' })}>Edit connection</Button>
            <Button variant="danger" onClick={() => setDialog({ kind: 'delete' })}>Delete connection</Button>
          </div>

          <ConnectionTest api={api} connection={connection} onChange={onChange} />

          <h3>Secrets</h3>
          {secrets.length === 0 ? (
            <Empty>No secrets stored. Add the credential that this connector needs.</Empty>
          ) : (
            <Table label="Secrets" columns={SECRET_COLUMNS}>
              {secrets.map(({ secret_name, last_four, updated_at }) => (
                <tr key={secret_name}>
                  <th scope="row" className="wg-mono">{secret_name}</th>
                  <td className="wg-mono">{last_four}</td>
                  <td><span className="wg-mono">{formatTimestamp(updated_at, 'UTC')}</span></td>
                  <td>
                    <Button onClick={() => setDialog({ kind: 'secret', name: secret_name })}>Replace<span className="wg-sr"> {secret_name}</span></Button>
                  </td>
                </tr>
              ))}
            </Table>
          )}
          <div className="wg-actions"><Button onClick={() => setDialog({ kind: 'secret', name: null })}>Add a secret</Button></div>

          <h3>Capabilities</h3>
          <ManifestTable manifest={connection.capability_manifest} />
          <div className="wg-actions"><Button onClick={() => setDialog({ kind: 'capabilities' })}>Edit capabilities</Button></div>
        </div>
      </Drawer>
      {dialog?.kind === 'edit' ? <EditConnectionDialog api={api} connection={connection} programs={programs} onSaved={saved} onClose={close} /> : null}
      {dialog?.kind === 'capabilities' ? <CapabilityDialog api={api} connection={connection} registered={registered} onSaved={saved} onClose={close} /> : null}
      {dialog?.kind === 'secret' ? <SecretDialog api={api} connection={connection} secretName={dialog.name} onSaved={saved} onClose={close} /> : null}
      {dialog?.kind === 'delete' ? (
        <ConfirmDialog
          title={`Delete connection ${display_name}?`}
          confirmLabel="Delete connection"
          onClose={close}
          onConfirm={async () => {
            await api.call('DELETE', `/api/settings/connections/${connection.id}`);
            await onDeleted(`Connection ${display_name} was deleted.`);
          }}
        >
          <p>This also deletes its stored secrets and cannot be undone. A connection with API keys or data cannot be deleted. Disable it instead.</p>
          <p className="wg-hint">Deleting needs a sign-in from the last 5 minutes.</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}
