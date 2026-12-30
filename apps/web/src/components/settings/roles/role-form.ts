import type { Role } from '@waggle/contracts/enums';
import { UuidSchema } from '@waggle/contracts/primitives';
import { createChecks } from '../form/checks';

export const ROLE_LABELS: Readonly<Record<Role, string>> = {
  owner: 'Owner',
  admin: 'Admin',
  marketer: 'Marketer',
  outreach: 'Outreach',
  reviewer: 'Reviewer',
  analyst: 'Analyst',
  volunteer: 'Volunteer',
  partner: 'Partner',
};

export interface RoleFields {
  user_id: string;
  /** Empty: the whole organization. */
  program_id: string;
  role: Role;
  can_export_contacts: boolean;
}

export function roleBody(values: RoleFields) {
  const { need, result } = createChecks();
  return result({
    user_id: need('user_id', UuidSchema.safeParse(values.user_id.trim()).data?.toLowerCase(), 'Enter a UUID: 32 hexadecimal digits in five groups.'),
    program_id: values.program_id || null,
    role: values.role,
    // Left over from an earlier choice of role, the flag would be refused with any other one (V3 §5.2).
    can_export_contacts: values.role === 'outreach' && values.can_export_contacts,
  });
}
