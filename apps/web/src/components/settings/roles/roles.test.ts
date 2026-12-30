import { outreachDenial, type RoleRow } from '@waggle/auth/access';
import type { Role } from '@waggle/contracts/enums';
import { describe, expect, it } from 'vitest';
import { PROGRAM_ID, USER_ID } from '../testing';
import { roleBody } from './role-form';
import { TRUTH_TABLE } from './truth-table';

const row = (role: Role, can_export_contacts = false): RoleRow => ({ role, can_export_contacts });
const denial = (rows: RoleRow[], reviewWindowActive: boolean, requireExport = false) =>
  outreachDenial({ orgStatus: 'active', program: { reviewWindowActive }, rows }, requireExport);

/** Role sets for each row of the table, in its order. */
const PEOPLE: RoleRow[][][] = [
  [[row('owner')], [row('admin')], [row('owner'), row('admin')]],
  [[row('owner'), row('outreach')], [row('admin'), row('outreach', true)]],
  [[row('outreach')], [row('outreach', true)]],
  [[row('reviewer')]],
  [[row('outreach'), row('reviewer')], [row('reviewer'), row('outreach', true)]],
  [[row('marketer')], [row('analyst')], [row('volunteer')], [row('partner')]],
];

describe('the truth table', () => {
  it.each(TRUTH_TABLE.map((entry, i) => ({ ...entry, people: PEOPLE[i] ?? [] })))('says for "$roles" what the API does', ({ closed, open, people }) => {
    expect(people.length).toBeGreaterThan(0);
    for (const rows of people) {
      expect(denial(rows, false) === null).toBe(closed.contacts.outcome === 'allowed');
      expect(denial(rows, true)).toBe('review_window_active');
      expect(open.contacts).toEqual({ outcome: 'denied', detail: '403 review_window_active' });
    }
  });

  it('has the six rows of the specification with their outcomes', () => {
    expect(TRUTH_TABLE.map(({ closed, open }) => [closed.grants.outcome, closed.contacts.outcome, open.grants.outcome, open.contacts.outcome])).toEqual([
      ['allowed', 'denied', 'allowed', 'denied'],
      ['allowed', 'allowed', 'blocked', 'denied'],
      ['not_applicable', 'allowed', 'blocked', 'denied'],
      ['not_applicable', 'denied', 'blocked', 'denied'],
      ['allowed', 'denied', 'blocked', 'denied'],
      ['not_applicable', 'denied', 'not_applicable', 'denied'],
    ]);
  });

  it('allows an export only with the flag on the outreach role itself', () => {
    expect(denial([row('outreach', true)], false, true)).toBeNull();
    expect(denial([row('owner', true), row('outreach')], false, true)).toBe('export_not_granted');
  });
});

describe('roleBody', () => {
  const values = { user_id: ` ${USER_ID.toUpperCase()} `, program_id: '', role: 'outreach' as const, can_export_contacts: true };

  it('sends the UUID in lower case and an organization role without a program', () => {
    expect(roleBody(values)).toEqual({ ok: true, body: { user_id: USER_ID, program_id: null, role: 'outreach', can_export_contacts: true } });
  });

  it('drops the export flag with any other role', () => {
    expect(roleBody({ ...values, role: 'admin', program_id: PROGRAM_ID })).toMatchObject({ body: { program_id: PROGRAM_ID, can_export_contacts: false } });
  });

  it.each(['', 'someone', 'person@example.invalid'])('does not accept %j as a person', (user_id) => {
    expect(roleBody({ ...values, user_id })).toMatchObject({ ok: false, errors: { user_id: expect.any(String) } });
  });
});
