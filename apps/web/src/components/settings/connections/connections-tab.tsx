'use client';

import { type ConnectionSettings, ConnectionSettingsSchema } from '@waggle/contracts/dtos';
import { Button, Empty, Section } from '@waggle/ui';
import { useCallback, useState } from 'react';
import { z } from 'zod';
import { ApiKeys } from '../api-keys/api-keys';
import { Loaded } from '../load/loaded';
import { Notice } from '../load/notice';
import { useApi, useLoad } from '../load/use-load';
import type { ConnectorType, SettingsProgram } from '../types';
import { CreateConnectionDialog } from './connection-dialogs';
import { ConnectionDrawer } from './connection-drawer';
import { ConnectionList } from './connection-list';

const ConnectionListSchema = z.object({ items: z.array(ConnectionSettingsSchema) });

interface ConnectionsTabProps {
  orgId: string;
  programs: readonly SettingsProgram[];
  types: readonly ConnectorType[];
}

export function ConnectionsTab({ orgId, programs, types }: ConnectionsTabProps) {
  const api = useApi(orgId);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  /** Newer than the list: what a running test has reported since. */
  const [tested, setTested] = useState<ConnectionSettings | null>(null);
  const list = useLoad(
    useCallback(
      async (signal: AbortSignal) => (await api.call('GET', '/api/settings/connections', { schema: ConnectionListSchema, signal })).items,
      [api],
    ),
  );
  const connections = list.data?.map((connection) => (connection.id === tested?.id ? tested : connection)) ?? null;
  const open = connections?.find(({ id }) => id === openId);

  async function reload() {
    await list.reload();
    setTested(null);
  }

  return (
    <>
      <div className="wg-split" data-open={open ? true : undefined}>
        <Section title="Connections">
          <p className="wg-secondary">
            A connection brings in arrivals, conversions or delivery events. What it can do follows from its capabilities, not from its name.
          </p>
          <div className="wg-actions"><Button variant="primary" onClick={() => setCreating(true)}>New connection</Button></div>
          <Notice message={notice} />
          <Loaded state={{ ...list, data: connections }} what="connections">
            {(items) =>
              items.length === 0
                ? <Empty>No connections yet. Create one to receive conversions from your origin.</Empty>
                : <ConnectionList connections={items} programs={programs} openId={openId} onOpen={setOpenId} />
            }
          </Loaded>
        </Section>
        {open ? (
          <ConnectionDrawer
            key={open.id}
            api={api}
            connection={open}
            registered={types.find(({ type }) => type === open.connector_type)}
            programs={programs}
            onChange={setTested}
            reload={reload}
            onDeleted={async (message) => {
              await reload();
              setOpenId(null);
              setNotice(message);
            }}
            onClose={() => setOpenId(null)}
          />
        ) : null}
      </div>
      <ApiKeys api={api} programs={programs} connections={connections ?? []} />
      {creating ? (
        <CreateConnectionDialog
          api={api}
          types={types}
          programs={programs}
          onSaved={async (message) => {
            await reload();
            setCreating(false);
            setNotice(message);
          }}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </>
  );
}
