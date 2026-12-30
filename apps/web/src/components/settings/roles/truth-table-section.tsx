import { Section, Status, Table } from '@waggle/ui';
import { OUTCOMES, type TruthCell, TRUTH_TABLE } from './truth-table';

export function TruthTableSection() {
  return (
    <Section title="Who can use contact data">
      <p>Owner and admin never include outreach. They need an explicit outreach role to read, export or remind.</p>
      <p>While the review window is open, contact data, exports and reminders are denied for every role.</p>
      <div className="settings-prose">
        <Table
          label="Access by role and review window"
          columns={[
            { key: 'roles', label: 'Roles of a person' },
            { key: 'closed-grants', label: 'Window closed: change roles' },
            { key: 'closed-contacts', label: 'Window closed: contact data' },
            { key: 'open-grants', label: 'Window open: change roles' },
            { key: 'open-contacts', label: 'Window open: contact data' },
          ]}
        >
          {TRUTH_TABLE.map(({ roles, closed, open }) => (
            <tr key={roles}>
              <th scope="row">{roles}</th>
              <Cell {...closed.grants} />
              <Cell {...closed.contacts} />
              <Cell {...open.grants} />
              <Cell {...open.contacts} />
            </tr>
          ))}
        </Table>
      </div>
      <p className="wg-hint">
        The roles of a person are their organization role together with their role on the program. 23514 is the refusal of the database, which this page
        reports as a review window conflict.
      </p>
    </Section>
  );
}

function Cell({ outcome, detail }: TruthCell) {
  const { label, tone } = OUTCOMES[outcome];
  return (
    <td>
      <span className="settings-cell">
        <Status tone={tone}>{label}</Status>
        {detail ? <span className="wg-secondary">{detail}</span> : null}
      </span>
    </td>
  );
}
