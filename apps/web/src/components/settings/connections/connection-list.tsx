import type { ConnectionSettings } from '@waggle/contracts/dtos';
import type { ConnectionStatus } from '@waggle/contracts/enums';
import { Button, Status, Table } from '@waggle/ui';
import type { SettingsProgram } from '../types';
import { CONNECTION_STATUS_LABELS } from './connection-form';
import { LastTest } from './connection-test';

const TONES = { pending: 'unavailable', active: 'measured', error: 'error', disabled: 'unavailable' } as const;

export const ConnectionStatusText = ({ status }: { status: ConnectionStatus }) => <Status tone={TONES[status]}>{CONNECTION_STATUS_LABELS[status]}</Status>;

export const programNameOf = (id: string | null, programs: readonly SettingsProgram[]): string =>
  id === null ? 'Whole organization' : (programs.find((program) => program.id === id)?.name ?? id);

interface ConnectionListProps {
  connections: readonly ConnectionSettings[];
  programs: readonly SettingsProgram[];
  openId: string | null;
  onOpen: (id: string) => void;
}

export function ConnectionList({ connections, programs, openId, onOpen }: ConnectionListProps) {
  return (
    <Table
      label="Connections"
      columns={[
        { key: 'name', label: 'Connection' }, { key: 'program', label: 'Program' }, { key: 'status', label: 'Status' },
        { key: 'test', label: 'Last test' }, { key: 'secrets', label: 'Secrets', numeric: true }, { key: 'actions', label: 'Actions', srOnly: true },
      ]}
    >
      {connections.map((connection) => (
        <tr key={connection.id} data-open={connection.id === openId || undefined}>
          <th scope="row">
            <span className="settings-cell"><span>{connection.display_name}</span><span className="wg-mono">{connection.connector_type}</span></span>
          </th>
          <td>{programNameOf(connection.program_id, programs)}</td>
          <td><ConnectionStatusText status={connection.status} /></td>
          <td><LastTest connection={connection} /></td>
          <td data-numeric>{connection.secrets.length}</td>
          <td>
            <Button aria-expanded={connection.id === openId} onClick={() => onOpen(connection.id)}>
              Open<span className="wg-sr"> {connection.display_name}</span>
            </Button>
          </td>
        </tr>
      ))}
    </Table>
  );
}
