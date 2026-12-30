import type { ConnectorCapabilityManifest } from '@waggle/contracts/manifest';
import { Status, Table } from '@waggle/ui';
import { manifestEntries } from './manifest';

export function ManifestTable({ manifest }: { manifest: ConnectorCapabilityManifest }) {
  return (
    <Table label="Capabilities" columns={[{ key: 'capability', label: 'Capability' }, { key: 'value', label: 'Value' }]}>
      {manifestEntries(manifest).map(({ key, label, value }) => (
        <tr key={key} data-manifest-entry={key}>
          <th scope="row"><span className="settings-cell"><span>{label}</span><span className="wg-mono">{key}</span></span></th>
          <td>{typeof value === 'string' ? value : value ? <Status tone="measured">On</Status> : <Status tone="unavailable">Off</Status>}</td>
        </tr>
      ))}
    </Table>
  );
}
