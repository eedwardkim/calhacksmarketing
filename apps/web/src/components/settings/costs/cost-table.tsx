import { Button, formatCents, formatCount, Status, Table, type TableColumn, Unavailable } from '@waggle/ui';
import { type CostEntry, type CostTargets, ENTRY_KIND_LABELS, SCOPE_LABELS, targetName } from './cost-entries';
import { PROVENANCE_LABELS } from '../../shared/provenance';

const COLUMNS: TableColumn[] = [
  { key: 'item', label: 'Item' },
  { key: 'kind', label: 'Kind' },
  { key: 'period', label: 'Period' },
  { key: 'cash', label: 'Cash', numeric: true },
  { key: 'labor', label: 'Labor', numeric: true },
  { key: 'in_kind', label: 'In kind', numeric: true },
  { key: 'loaded', label: 'Total', numeric: true },
  { key: 'source', label: 'Source' },
  { key: 'status', label: 'Status' },
];
const ACTIONS: TableColumn = { key: 'actions', label: 'Actions', srOnly: true };

interface CostTableProps {
  entries: readonly CostEntry[];
  targets: CostTargets;
  canEdit: boolean;
  onReplace: (entry: CostEntry) => void;
  onWithdraw: (entry: CostEntry) => void;
}

export function CostTable({ entries, targets, canEdit, onReplace, onWithdraw }: CostTableProps) {
  return (
    <Table label="Costs" columns={canEdit ? [...COLUMNS, ACTIONS] : COLUMNS}>
      {entries.map((entry) => {
        const name = targetName(entry, targets);
        const about = <span className="wg-sr"> cost of {name}, {entry.period_start} to {entry.period_end}</span>;
        const detail = [SCOPE_LABELS[entry.scope_kind], entry.drop_key].filter((text) => text !== null && text !== name).join(', ');
        return (
          <tr key={entry.id}>
            <th scope="row"><span className="settings-cell"><span>{name}</span><span className="wg-muted">{detail}</span></span></th>
            <td>{ENTRY_KIND_LABELS[entry.entry_kind]}</td>
            <td><span className="wg-mono">{entry.period_start} to {entry.period_end}</span></td>
            <td data-numeric>{formatCents(entry.cash_cents, entry.currency)}</td>
            <td data-numeric><Labor entry={entry} /></td>
            <td data-numeric>{formatCents(entry.in_kind_cents, entry.currency)}</td>
            <td data-numeric>{formatCents(entry.loaded_cents, entry.currency)}</td>
            <td>{entry.provenance === 'estimated' ? <Status tone="estimated">{PROVENANCE_LABELS.estimated}</Status> : PROVENANCE_LABELS[entry.provenance]}</td>
            <td>{entry.status === 'active' ? <Status tone="measured">In force</Status> : <Status tone="unavailable">Superseded</Status>}</td>
            {canEdit ? (
              <td>
                {entry.status === 'active' ? (
                  <span className="settings-table-actions">
                    <Button onClick={() => onReplace(entry)}>Replace{about}</Button>
                    <Button onClick={() => onWithdraw(entry)}>Withdraw{about}</Button>
                  </span>
                ) : null}
              </td>
            ) : null}
          </tr>
        );
      })}
    </Table>
  );
}

function Labor({ entry: { labor_minutes, labor_rate_cents_snapshot, currency } }: { entry: CostEntry }) {
  if (labor_minutes === 0 || labor_rate_cents_snapshot === null) return <Unavailable reason="No labor recorded" />;
  return <>{formatCount(labor_minutes)} min at {formatCents(labor_rate_cents_snapshot, currency)}/h</>;
}

export function UncostedTable({ buckets }: { buckets: CostTargets['buckets'] }) {
  return (
    <Table
      label="Source buckets without a cost"
      columns={[{ key: 'bucket', label: 'Source bucket' }, { key: 'cost', label: 'Cost', numeric: true }, { key: 'status', label: 'Status' }]}
    >
      {buckets.map(({ id, name }) => (
        <tr key={id}>
          <th scope="row">{name}</th>
          <td data-numeric><Unavailable reason="No cost recorded" /></td>
          <td><Status tone="unavailable">Uncosted</Status></td>
        </tr>
      ))}
    </Table>
  );
}
