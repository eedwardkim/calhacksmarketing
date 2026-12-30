import type { ReactNode } from 'react';

export interface TableColumn {
  key: string;
  label: ReactNode;
  numeric?: boolean;
  /** For a column whose header has no visible text, such as row actions. */
  srOnly?: boolean;
}

interface TableProps {
  /** Names the scrolling region and the table. */
  label: string;
  columns: readonly TableColumn[];
  /** Rows of <tr>. Mark numeric cells with data-numeric. */
  children: ReactNode;
  footer?: ReactNode;
  /** Scrolls vertically as well, which keeps the header and the pinned footer in view. */
  tall?: boolean;
}

/** The region can be focused, so the keyboard can scroll it (SC 2.1.1). */
export function Table({ label, columns, children, footer, tall = false }: TableProps) {
  return (
    <div className="wg-table-region" role="region" aria-label={label} tabIndex={0} data-tall={tall || undefined}>
      <table className="wg-table">
        <caption className="wg-sr">{label}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} scope="col" data-numeric={column.numeric || undefined}>
                {column.srOnly ? <span className="wg-sr">{column.label}</span> : column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
        {footer ? <tfoot>{footer}</tfoot> : null}
      </table>
    </div>
  );
}
