import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createApiClient } from '../../lib/api-client';
import { NewKeyDialog } from './api-keys/api-key-dialogs';
import { CapabilityDialog, SecretDialog } from './connections/connection-dialogs';
import { ConnectionDrawer } from './connections/connection-drawer';
import { DAMAGED_MANIFEST } from './connections/manifest';
import { CostDialog } from './costs/cost-dialog';
import { CreateProgramDialog } from './organization/program-dialog';
import { PrivacyDialog } from './privacy/privacy-dialog';
import { RoleDialog } from './roles/role-dialog';
import { StageDialog } from './stages/stage-dialog';
import { BUCKET_ID, connection, costEntry, DELIVERY, ORG_ID, PROGRAM_ID, PROGRAMS, programSettings, USER_ID, WEBHOOK } from './testing';

const api = createApiClient(ORG_ID, () => Promise.reject(new Error('rendering must not send anything')));
const shared = { api, onSaved: async () => undefined, onClose: () => undefined };
const render = (element: ReactElement) => renderToStaticMarkup(element);
/** The opening tag of the control that a label belongs to. */
function control(html: string, label: string): string {
  const id = html.match(new RegExp(`<label for="([^"]+)">${label}</label>`))?.[1];
  return html.match(new RegExp(`<(?:input|select|textarea)[^>]* id="${id}"[^>]*>`))?.[0] ?? '';
}
const checkbox = (html: string, label: string) => html.match(new RegExp(`<input([^>]*)/><span>${label}</span>`))?.[1] ?? '';
const optionsIn = (html: string, label: string) => {
  const id = html.match(new RegExp(`<label for="([^"]+)">${label}</label>`))?.[1];
  const select = html.match(new RegExp(`<select[^>]* id="${id}"[^>]*>(.*?)</select>`))?.[1] ?? '';
  return [...select.matchAll(/<option[^>]*>(.*?)<\/option>/g)].map(([, name]) => name);
};

describe('a sensitive form', () => {
  it('says before anybody types that it needs a fresh sign-in', () => {
    expect(render(createElement(CreateProgramDialog, shared))).toContain('Saving needs a sign-in from the last 5 minutes.');
    expect(render(createElement(PrivacyDialog, { ...shared, program: programSettings() }))).toContain('Saving needs a sign-in from the last 5 minutes.');
  });
});

describe('RoleDialog', () => {
  const scopes = [{ value: '', label: 'Whole organization' }, { value: PROGRAM_ID, label: 'Spring' }];
  const dialog = (role: 'outreach' | 'reviewer' | null, grantOwner = true) =>
    render(createElement(RoleDialog, {
      ...shared, scopes, grantOwner, assignment: role && { user_id: USER_ID, program_id: PROGRAM_ID, role, can_export_contacts: false },
    }));

  it('asks for a UUID, and starts with one program rather than the whole organization', () => {
    const html = dialog(null);
    expect(control(html, 'Enter user UUID')).toContain('<input');
    expect(html).toContain(`<option value="${PROGRAM_ID}" selected="">Spring</option>`);
  });

  it('offers the export only with the outreach role', () => {
    expect(dialog('outreach')).toContain('May export contact data');
    expect(dialog('reviewer')).not.toContain('May export contact data');
    expect(dialog(null)).not.toContain('May export contact data');
  });

  it('offers the owner role only to an owner', () => {
    expect(optionsIn(dialog(null), 'Role')).toContain('Owner');
    expect(optionsIn(dialog(null, false), 'Role')).not.toContain('Owner');
  });
});

describe('CostDialog', () => {
  const targets = { buckets: [{ id: BUCKET_ID, name: 'Posters' }], campaigns: [], links: [] };

  it('starts without an amount, not with zero', () => {
    const html = render(createElement(CostDialog, { ...shared, program: { id: PROGRAM_ID, name: 'Spring', currency: 'EUR' }, targets, replaces: null }));
    expect(html).toMatch(/<label for="[^"]+">Cash \(EUR\)<\/label><input[^>]*value=""/);
    expect(html).toContain('Required. 0 means it cost nothing.');
  });

  it('explains what makes an entry replace another', () => {
    const html = render(createElement(CostDialog, { ...shared, program: { id: PROGRAM_ID, name: 'Spring', currency: 'EUR' }, targets, replaces: costEntry() }));
    expect(html).toContain('Replace cost of Posters');
    expect(html).toContain('as long as item, drop key, kind and period stay the same');
    expect(html).toContain('value="120.50"');
  });
});

describe('StageDialog', () => {
  it('does not offer a second primary goal for a new stage', () => {
    const dialog = (goalTaken: boolean) => render(createElement(StageDialog, { ...shared, programId: PROGRAM_ID, stage: null, position: 4, goalTaken }));
    expect(checkbox(dialog(true), 'Primary goal')).toContain('disabled');
    expect(dialog(true)).toContain('This program already has a primary goal.');
    expect(checkbox(dialog(false), 'Primary goal')).not.toContain('disabled');
  });
});

describe('connections', () => {
  const drawer = (patch: Parameters<typeof connection>[0]) =>
    render(createElement(ConnectionDrawer, {
      api, connection: connection(patch), registered: WEBHOOK, programs: PROGRAMS, onChange: () => undefined, reload: async () => undefined,
      onDeleted: async () => undefined, onClose: () => undefined,
    }));

  it('shows all 16 manifest entries and of a secret only its last four characters', () => {
    const html = drawer({ secrets: [{ secret_name: 'api_key', provider: 'p', key_version: 1, last_four: 'wxyz', updated_at: '2026-10-01T00:00:00.000Z' }] });
    expect(html.match(/data-manifest-entry=/g)).toHaveLength(16);
    expect(html).toContain('wxyz');
    expect(html).toContain('Never tested');
  });

  it('offers to look for the result of a test that is still queued', () => {
    expect(drawer({ last_test_status: 'pending' })).toContain('Check for the result');
    expect(drawer({ last_test_status: 'ok' })).not.toContain('Check for the result');
  });

  it('says how to repair damaged capabilities', () => {
    expect(drawer({ last_error_class: DAMAGED_MANIFEST, status: 'error' })).toContain('Open Edit capabilities and save them again.');
  });

  it('lets nobody select what the connector type does not offer', () => {
    const html = render(createElement(CapabilityDialog, { ...shared, connection: connection(), registered: WEBHOOK }));
    expect(checkbox(html, 'Uses wrapped short links')).not.toContain('disabled');
    expect(checkbox(html, 'Sends reminders')).toContain('disabled');
    expect(optionsIn(render(createElement(CapabilityDialog, { ...shared, connection: connection(), registered: DELIVERY })), 'Audience')).toEqual(['Mixed or unknown']);
  });

  it('hides a credential while it is typed', () => {
    const html = render(createElement(SecretDialog, { ...shared, connection: connection(), secretName: 'api_key' }));
    expect(control(html, 'Value')).toContain('type="password"');
    expect(control(html, 'Secret name')).toContain('readOnly');
  });
});

describe('NewKeyDialog', () => {
  it('shows both values once, with the warning, and in no link', () => {
    const html = render(createElement(NewKeyDialog, { created: { token: 'synthetic-token', signing_secret: 'synthetic-secret' }, onClose: () => undefined }));
    expect(html).toContain('These two values are not shown again.');
    expect(control(html, 'Token')).toContain('value="synthetic-token"');
    expect(control(html, 'Signing secret')).toContain('value="synthetic-secret"');
    expect(html).not.toContain('<a ');
  });
});
