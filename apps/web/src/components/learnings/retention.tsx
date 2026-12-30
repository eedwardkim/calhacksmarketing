import { Empty, formatCount, Section, Table, Unavailable } from '@waggle/ui';
import { WITHHELD, WITHHELD_NOTE } from '../overview/withheld';
import type { Cell } from './cell';

export interface CohortGroup {
  key: string;
  label: string;
  /** In the order of the columns. */
  cells: Cell[];
}

export interface RetentionData {
  columns: { key: string; label: string }[];
  rows: CohortGroup[];
  total: CohortGroup;
}

export function Retention({ data }: { data: RetentionData | null }) {
  return (
    <Section title="Retention & Referrals">
      {data === null ? <Empty>No cohort retention or referral rows have been computed for this program yet.</Empty> : <CohortTable data={data} />}
    </Section>
  );
}

function CohortTable({ data: { columns, rows, total } }: { data: RetentionData }) {
  return (
    <>
      <Table
        label="First-time and returning people"
        columns={[{ key: 'group', label: 'Group' }, ...columns.map(({ key, label }) => ({ key, label, numeric: true }))]}
        footer={<CohortRow group={total} />}
      >
        {rows.map((row) => <CohortRow key={row.key} group={row} />)}
      </Table>
      <div className="wg-secondary insights-note">
        <p>Returning people took part in an earlier program of the series. Referred people came through another participant.</p>
        <p>{WITHHELD_NOTE}</p>
      </div>
    </>
  );
}

function CohortRow({ group: { label, cells } }: { group: CohortGroup }) {
  return (
    <tr>
      <th scope="row">{label}</th>
      {cells.map((cell, index) => (
        <td key={index} data-numeric>{cell.count === null ? <Unavailable reason={WITHHELD[cell.withheld]} /> : formatCount(cell.count)}</td>
      ))}
    </tr>
  );
}
