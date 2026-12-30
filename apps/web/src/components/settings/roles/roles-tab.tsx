'use client';

import { type RoleAssignment, RoleAssignmentSchema } from '@waggle/contracts/dtos';
import { Banner, Button, Empty, Section, Table, Unavailable } from '@waggle/ui';
import { useCallback, useState } from 'react';
import { z } from 'zod';
import { programNameOf } from '../connections/connection-list';
import { ConfirmDialog } from '../form/confirm-dialog';
import { Loaded } from '../load/loaded';
import { Notice } from '../load/notice';
import { useApi, useLoad } from '../load/use-load';
import type { SettingsProgram } from '../types';
import { RoleDialog } from './role-dialog';
import { ROLE_LABELS } from './role-form';

const RoleListSchema = z.object({ items: z.array(RoleAssignmentSchema) });

type Dialog = { kind: 'create' } | { kind: 'edit' | 'remove'; assignment: RoleAssignment } | null;

interface RolesTabProps {
  orgId: string;
  userId: string;
  programs: readonly SettingsProgram[];
  /** Somebody who only administers one program sees and changes the roles of that program. Null: all of them. */
  onlyProgramId: string | null;
  grantOwner: boolean;
}

export function RolesTab({ orgId, userId, programs, onlyProgramId, grantOwner }: RolesTabProps) {
  const api = useApi(orgId);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState({ message: '', conflict: false });
  const list = useLoad(
    useCallback(
      async (signal: AbortSignal) => {
        const query = { program_id: onlyProgramId };
        return (await api.call('GET', '/api/settings/roles', { query, schema: RoleListSchema, signal })).items;
      },
      [api, onlyProgramId],
    ),
  );
  const scopes = [
    ...(onlyProgramId === null ? [{ value: '', label: 'Whole organization' }] : []),
    ...programs.filter(({ id }) => onlyProgramId === null || id === onlyProgramId).map(({ id, name }) => ({ value: id, label: name })),
  ];
  const nameOf = (assignment: RoleAssignment) => programNameOf(assignment.program_id, programs);

  async function finish(message: string, conflict = false) {
    await list.reload();
    setDialog(null);
    setNotice({ message, conflict });
  }

  return (
    <Section title="Roles">
      <p className="wg-secondary">A role applies to the whole organization or to one program. People are listed by the ID of their account.</p>
      <div className="wg-actions"><Button variant="primary" onClick={() => setDialog({ kind: 'create' })}>Give a role</Button></div>
      <Notice message={notice.message} />
      {notice.conflict ? (
        <Banner tone="stale" live>
          <p>This person now holds both reviewer and outreach access on a program.</p>
          <p className="wg-secondary">They cannot use contact data, and the review window of that program cannot open until one of the two roles is removed.</p>
        </Banner>
      ) : null}
      <Loaded state={list} what="roles">
        {(items) =>
          items.length === 0 ? (
            <Empty>Nobody has a role here yet. Give the first one with the ID of a user account.</Empty>
          ) : (
            <Table
              label="Roles"
              columns={[
                { key: 'user', label: 'User' }, { key: 'scope', label: 'Applies to' }, { key: 'role', label: 'Role' },
                { key: 'export', label: 'Contact export' }, { key: 'actions', label: 'Actions', srOnly: true },
              ]}
            >
              {items.map((assignment) => {
                const { user_id, program_id, role, can_export_contacts } = assignment;
                const about = <span className="wg-sr"> role of {user_id}, {nameOf(assignment)}</span>;
                const locked = role === 'owner' && !grantOwner;
                return (
                  <tr key={`${user_id}:${program_id}`}>
                    <th scope="row"><span className="wg-mono">{user_id}</span>{user_id === userId ? ' (you)' : null}</th>
                    <td>{nameOf(assignment)}</td>
                    <td>{ROLE_LABELS[role]}</td>
                    <td>{role !== 'outreach' ? <Unavailable reason="Only outreach can include it" /> : can_export_contacts ? 'Yes' : 'No'}</td>
                    <td>
                      {locked ? <span className="wg-muted">Only an owner can change this</span> : (
                        <span className="settings-table-actions">
                          <Button onClick={() => setDialog({ kind: 'edit', assignment })}>Change{about}</Button>
                          <Button onClick={() => setDialog({ kind: 'remove', assignment })}>Remove{about}</Button>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </Table>
          )
        }
      </Loaded>
      {dialog?.kind === 'create' || dialog?.kind === 'edit' ? (
        <RoleDialog
          api={api}
          assignment={dialog.kind === 'edit' ? dialog.assignment : null}
          scopes={scopes}
          grantOwner={grantOwner}
          onSaved={finish}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'remove' ? (
        <ConfirmDialog
          title={`Remove the role ${ROLE_LABELS[dialog.assignment.role]}?`}
          confirmLabel="Remove role"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const { user_id, program_id } = dialog.assignment;
            await api.call('DELETE', `/api/settings/roles/${user_id}`, { query: { program_id } });
            await finish(`The role of ${user_id} was removed.`);
          }}
        >
          <p className="wg-break">
            {dialog.assignment.user_id} loses this role on {nameOf(dialog.assignment)}.
            {dialog.assignment.user_id === userId ? ' This is your own account.' : null}
          </p>
          <p className="wg-hint">Removing needs a sign-in from the last 5 minutes.</p>
        </ConfirmDialog>
      ) : null}
    </Section>
  );
}
