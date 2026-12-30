import { Section, Table } from '@waggle/ui';
import { RETENTION } from './retention';

export function RetentionSection() {
  return (
    <Section title="Retention">
      <p className="wg-secondary">These periods are the same for every program and cannot be changed here.</p>
      <div className="settings-prose">
        <Table label="Retention schedule" columns={[{ key: 'data', label: 'Data' }, { key: 'kept', label: 'Kept for' }]}>
          {RETENTION.map(({ data, kept }) => <tr key={data}><th scope="row">{data}</th><td>{kept}</td></tr>)}
        </Table>
      </div>
    </Section>
  );
}
