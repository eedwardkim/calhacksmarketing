'use client';

import { type ProgramSettings, ProgramSettingsSchema } from '@waggle/contracts/dtos';
import { Button, Empty, formatCents, Section, Table, type TableColumn, Unavailable } from '@waggle/ui';
import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';
import { z } from 'zod';
import { appHref } from '../../shell/hrefs';
import { ConfirmDialog } from '../form/confirm-dialog';
import { Loaded } from '../load/loaded';
import { Notice } from '../load/notice';
import { useApi, useLoad } from '../load/use-load';
import { ReadOnlyNote } from '../permission-required';
import type { SettingsPermissions, SettingsProgram } from '../types';
import { PROGRAM_STATE_LABELS } from './labels';
import { CreateProgramDialog, EditProgramDialog } from './program-dialog';

const ProgramListSchema = z.object({ items: z.array(ProgramSettingsSchema) });

const COLUMNS: TableColumn[] = [
  { key: 'name', label: 'Program' },
  { key: 'state', label: 'State' },
  { key: 'timezone', label: 'Time zone' },
  { key: 'currency', label: 'Currency' },
  { key: 'rate', label: 'Labor per hour', numeric: true },
  { key: 'privacy', label: 'Privacy' },
  { key: 'actions', label: 'Actions', srOnly: true },
];

type Dialog = { kind: 'create' } | { kind: 'edit' | 'delete'; program: ProgramSettings } | null;

interface ProgramsProps {
  orgId: string;
  orgParam: string | null;
  programs: readonly SettingsProgram[];
  selectedId: string | null;
  permissions: SettingsPermissions;
}

export function Programs({ orgId, orgParam, programs, selectedId, permissions }: ProgramsProps) {
  const { manageOrganization, listPrograms, adminProgramIds } = permissions;
  const api = useApi(orgId);
  const router = useRouter();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState('');
  const list = useLoad(
    useCallback(
      async (signal: AbortSignal) => {
        if (listPrograms) return (await api.call('GET', '/api/programs', { schema: ProgramListSchema, signal })).items;
        return Promise.all(programs.map(({ id }) => api.call('GET', `/api/programs/${id}`, { schema: ProgramSettingsSchema, signal })));
      },
      [api, listPrograms, programs],
    ),
  );
  const canEdit = (id: string) => manageOrganization || adminProgramIds.includes(id);

  async function finish(message: string) {
    await list.reload();
    setDialog(null);
    setNotice(message);
    router.refresh(); // the program names in the navigation
  }

  return (
    <Section title="Programs">
      {manageOrganization ? (
        <div className="wg-actions"><Button variant="primary" onClick={() => setDialog({ kind: 'create' })}>New program</Button></div>
      ) : (
        <ReadOnlyNote roles="Only owners and admins of the organization" action="create programs" />
      )}
      <Notice message={notice} />
      <Loaded state={list} what="programs">
        {(items) =>
          items.length === 0 ? (
            <Empty>No programs yet. Create the first one, then add its stages.</Empty>
          ) : (
            <Table label="Programs" columns={COLUMNS}>
              {items.map((program) => (
                <tr key={program.id}>
                  <th scope="row"><span className="settings-cell"><span>{program.name}</span><span className="wg-mono">{program.slug}</span></span></th>
                  <td>{PROGRAM_STATE_LABELS[program.current_state]}</td>
                  <td>{program.timezone}</td>
                  <td>{program.currency}</td>
                  <td data-numeric>
                    {program.default_labor_rate_cents === null
                      ? <Unavailable reason="No labor rate, so labor has no price" />
                      : formatCents(program.default_labor_rate_cents, program.currency)}
                  </td>
                  <td>{program.privacy_mode}</td>
                  <td>
                    {canEdit(program.id) ? (
                      <span className="settings-table-actions">
                        <Button onClick={() => setDialog({ kind: 'edit', program })}>Edit<span className="wg-sr"> {program.name}</span></Button>
                        <Button onClick={() => setDialog({ kind: 'delete', program })}>Delete<span className="wg-sr"> {program.name}</span></Button>
                      </span>
                    ) : <span className="wg-muted">View only</span>}
                  </td>
                </tr>
              ))}
            </Table>
          )
        }
      </Loaded>
      {dialog?.kind === 'create' ? <CreateProgramDialog api={api} onSaved={finish} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'edit' ? <EditProgramDialog api={api} program={dialog.program} onSaved={finish} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'delete' ? (
        <ConfirmDialog
          title={`Delete program ${dialog.program.name}?`}
          confirmLabel="Delete program"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await api.call('DELETE', `/api/programs/${dialog.program.id}`);
            // The address may name the deleted program, and then it would no longer open.
            if (dialog.program.id === selectedId) window.location.assign(appHref('/settings', orgParam));
            else await finish(`Program ${dialog.program.name} was deleted.`);
          }}
        >
          <p>This cannot be undone. Only a program without stages, links, connections or data can be deleted.</p>
          <p className="wg-hint">Deleting needs a sign-in from the last 5 minutes.</p>
        </ConfirmDialog>
      ) : null}
    </Section>
  );
}
