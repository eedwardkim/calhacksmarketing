'use client';

import { type AuditEntry, type AuditListDto, AuditListDtoSchema } from '@waggle/contracts/dtos';
import { Empty, formatCount, formatTimestamp, Section, SelectField, Table, Unavailable } from '@waggle/ui';
import { useCallback, useState } from 'react';
import type { ApiClient } from '../../../lib/api-client';
import { RequestError } from '../../shared/request-error';
import { useRequest } from '../../shared/use-request';
import { ActionButton } from '../form/action-button';
import { optionsOf } from '../form/options';
import { Loaded } from '../load/loaded';
import { useApi, useLoad } from '../load/use-load';
import { actorOf, AUDIT_ACTION_LABELS, detailsOf } from './audit-entries';

const PAGE_SIZE = 50;

const loadPage = (api: ApiClient, action: string, cursor: string | null, signal?: AbortSignal): Promise<AuditListDto> =>
  api.call('GET', '/api/audit', { query: { limit: PAGE_SIZE, action, cursor }, schema: AuditListDtoSchema, signal });

export function AuditSection({ orgId }: { orgId: string }) {
  const api = useApi(orgId);
  const [action, setAction] = useState('');
  return (
    <Section title="Audit log">
      <p className="wg-secondary">Newest first, for the whole organization. Entries cannot be changed or deleted.</p>
      <div className="wg-form">
        <SelectField
          label="Action"
          options={[{ value: '', label: 'Every action' }, ...optionsOf(AUDIT_ACTION_LABELS)]}
          value={action}
          onChange={(event) => setAction(event.target.value)}
        />
      </div>
      <AuditPages key={action} api={api} action={action} />
    </Section>
  );
}

function AuditPages({ api, action }: { api: ApiClient; action: string }) {
  const first = useLoad(useCallback((signal: AbortSignal) => loadPage(api, action, null, signal), [api, action]));
  /** The pages after the first one, as one. */
  const [more, setMore] = useState<AuditListDto | null>(null);
  const request = useRequest();
  return (
    <Loaded state={first} what="the audit log">
      {(page) => {
        const items = more ? [...page.items, ...more.items] : page.items;
        const cursor = more ? more.next_cursor : page.next_cursor;
        if (items.length === 0) {
          return <Empty>{action === '' ? 'Nothing has been logged yet.' : 'No entries for this action. Choose another one above.'}</Empty>;
        }
        const loadMore = async () => {
          const next = await loadPage(api, action, cursor);
          setMore((shown) => ({ items: [...(shown?.items ?? []), ...next.items], next_cursor: next.next_cursor }));
        };
        return (
          <>
            <AuditTable entries={items} />
            <p role="status" className="wg-secondary">{shownText(items.length, cursor === null)}</p>
            <RequestError error={request.error} />
            {cursor === null ? null : (
              <div className="wg-actions"><ActionButton pending={request.pending} onClick={() => void request.run(loadMore)}>Load more</ActionButton></div>
            )}
          </>
        );
      }}
    </Loaded>
  );
}

const shownText = (count: number, all: boolean): string =>
  `${count === 1 ? '1 entry' : `${formatCount(count)} entries`} shown${all ? ', which is all of them' : ''}.`;

export function AuditTable({ entries }: { entries: readonly AuditEntry[] }) {
  return (
    <div className="settings-prose">
      <Table
        label="Audit log"
        columns={[
          { key: 'time', label: 'Time' }, { key: 'action', label: 'Action' }, { key: 'actor', label: 'Who' }, { key: 'target', label: 'What' },
          { key: 'rows', label: 'Rows', numeric: true }, { key: 'details', label: 'Details' },
        ]}
      >
        {entries.map((entry) => {
          const details = detailsOf(entry);
          return (
            <tr key={entry.id}>
              <td><span className="wg-mono">{formatTimestamp(entry.created_at, 'UTC')}</span></td>
              <th scope="row">{AUDIT_ACTION_LABELS[entry.action]}</th>
              <td className="wg-mono wg-break">{actorOf(entry)}</td>
              <td className="wg-mono wg-break">{entry.target_type} {entry.target_id}</td>
              <td data-numeric>{entry.row_count === null ? <Unavailable reason="Does not apply" /> : formatCount(entry.row_count)}</td>
              <td className="wg-mono wg-break">{details === '' ? <Unavailable reason="No details" /> : details}</td>
            </tr>
          );
        })}
      </Table>
    </div>
  );
}
