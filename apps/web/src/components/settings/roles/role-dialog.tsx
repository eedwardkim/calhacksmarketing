'use client';

import type { RoleAssignment } from '@waggle/contracts/dtos';
import { type Role, ROLES } from '@waggle/contracts/enums';
import { Check, SelectField, type SelectOption, TextField } from '@waggle/ui';
import { z } from 'zod';
import type { ApiClient } from '../../../lib/api-client';
import { EditDialog } from '../form/edit-dialog';
import { useForm } from '../form/use-form';
import { roleBody, ROLE_LABELS, type RoleFields } from './role-form';

const ChangedSchema = z.object({ warning: z.literal('reviewer_outreach_conflict').nullable() });

interface RoleDialogProps {
  api: ApiClient;
  /** The role to change, or null for a new one. */
  assignment: RoleAssignment | null;
  scopes: readonly SelectOption[];
  /** Only an owner may add, change or remove an owner. */
  grantOwner: boolean;
  onSaved: (message: string, conflict: boolean) => Promise<void>;
  onClose: () => void;
}

export function RoleDialog({ api, assignment, scopes, grantOwner, onSaved, onClose }: RoleDialogProps) {
  // Starts with one program, because a role on the whole organization should be somebody's decision.
  const narrowest = scopes.find(({ value }) => value !== '')?.value ?? '';
  const form = useForm<RoleFields>(
    assignment
      ? { ...assignment, program_id: assignment.program_id ?? '' }
      : { user_id: '', program_id: narrowest, role: 'analyst', can_export_contacts: false },
  );
  const offered: readonly Role[] = grantOwner ? ROLES : ROLES.filter((role) => role !== 'owner');
  const save = () =>
    form.submit(roleBody, async (body) => {
      const { warning } = await api.call('POST', '/api/settings/roles', { body, schema: ChangedSchema });
      await onSaved(`${body.user_id} now has the role ${ROLE_LABELS[body.role].toLowerCase()}.`, warning !== null);
    });
  return (
    <EditDialog title={assignment ? 'Change a role' : 'Give a role'} form={form} submitLabel="Save role" onSubmit={save} onClose={onClose} freshSignIn>
      <TextField
        {...form.text('user_id')}
        label="Enter user UUID"
        wide
        mono
        readOnly={assignment !== null}
        spellCheck={false}
        hint="This page has no directory of people. Ask the person for the ID of their account."
      />
      <SelectField
        {...form.text('program_id')}
        label="Applies to"
        options={assignment ? scopes.filter(({ value }) => value === (assignment.program_id ?? '')) : scopes}
        hint="A person has one role per place. A new one replaces it."
      />
      <SelectField
        {...form.text('role')}
        label="Role"
        options={offered.map((role) => ({ value: role, label: ROLE_LABELS[role] }))}
        hint={grantOwner ? undefined : 'Only an owner can make somebody an owner.'}
      />
      {form.values.role === 'outreach' ? (
        <div className="wg-wide"><Check {...form.flag('can_export_contacts')}>May export contact data</Check></div>
      ) : null}
    </EditDialog>
  );
}
