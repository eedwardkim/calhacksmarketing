import type { ApiKeySettings, AuditEntry } from '@waggle/contracts/dtos';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyTable } from './api-keys/api-keys';
import { AuditTable } from './privacy/audit-section';
import { SettingsView, type SettingsViewProps } from './settings-view';
import { SETTINGS_TABS, settingsTab, type SettingsTabKey } from './tabs';
import {
  BUCKET_ID, connection, costEntry, DELIVERY, EVERYTHING, NOTHING, ORG_ID, OTHER_USER_ID, PROGRAM_ID, PROGRAMS, programSettings, USER_ID, WEBHOOK,
} from './testing';

/** What the next lists of the page have loaded, in the order in which they are rendered. Without an entry a list is still loading. */
const loaded = vi.hoisted((): unknown[] => []);
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock('./load/use-load', () => ({
  useApi: () => ({}),
  useLoad: () => {
    const data = loaded.shift() ?? null;
    return { data, loading: data === null, error: null, reload: async () => undefined };
  },
}));
beforeEach(() => {
  loaded.length = 0;
});

const render = (tab: SettingsTabKey, patch: Partial<SettingsViewProps> = {}, data: unknown[] = []) => {
  loaded.push(...data);
  const props: SettingsViewProps = {
    tab: settingsTab(tab), orgParam: null, userId: USER_ID, organization: { id: ORG_ID, slug: 'org-a', name: 'Org A', status: 'active' },
    programs: PROGRAMS, program: PROGRAMS[0] ?? null, permissions: EVERYTHING, connectorTypes: [WEBHOOK, DELIVERY], density: 'comfortable', ...patch,
  };
  return renderToStaticMarkup(createElement(SettingsView, props));
};
const text = (html: string) => html.replace(/<span class="wg-sr">.*?<\/span>/g, ' ').replace(/<[^>]+>/g, ' ').replaceAll('&amp;', '&').replace(/\s+/g, ' ');
const headings = (html: string) => [...html.matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map(([, title]) => title?.replaceAll('&amp;', '&'));
const nav = (html: string, label: string) => html.match(new RegExp(`<nav aria-label="${label}">.*?</nav>`))?.[0] ?? '';
const buttons = (html: string) => [...html.matchAll(/<button.*?<\/button>/g)].map(([button]) => text(button).trim());

describe('the navigation', () => {
  it('has exactly eight tabs, as links that keep the program and the organization', () => {
    const tabs = nav(render('tags', { orgParam: ORG_ID }), 'Settings');
    expect([...tabs.matchAll(/<a [^>]*>(.*?)<\/a>/g)].map(([, label]) => label?.replaceAll('&amp;', '&'))).toEqual([
      'Organization & Programs', 'Stages', 'Tags', 'Cost Presets', 'Connectors & Capabilities', 'Roles & Access', 'Privacy, Retention & Audit', 'Display & Presets',
    ]);
    expect(tabs).toContain(`href="/settings?org_id=${ORG_ID}&amp;tab=stages&amp;program_id=${PROGRAM_ID}"`);
    expect(tabs.match(/aria-current="page"/g)).toHaveLength(1);
    expect(tabs).toMatch(/aria-current="page">Tags</);
  });

  it('opens the first tab for no name and for an unknown one', () => {
    expect([settingsTab(undefined).key, settingsTab('nope').key, settingsTab('display').key]).toEqual(['organization', 'organization', 'display']);
  });

  it('offers a choice of programs only where a tab is about one', () => {
    const withPicker = SETTINGS_TABS.filter(({ key }) => nav(render(key), 'Program') !== '').map(({ key }) => key);
    expect(withPicker).toEqual(['stages', 'tags', 'costs', 'privacy']);
    expect(nav(render('stages'), 'Program')).toMatch(/tab=stages&amp;program_id=[^"]*" aria-current="true">Spring</);
  });

  it('says what to do first when there is no program', () => {
    for (const key of ['stages', 'tags', 'costs', 'privacy'] as const) {
      expect(text(render(key, { programs: [], program: null }))).toContain('There is no program yet. Create one under Organization & Programs first.');
    }
  });
});

describe('every tab', () => {
  it('announces what it is loading', () => {
    for (const key of ['organization', 'stages', 'tags', 'costs', 'connectors', 'roles', 'privacy'] as const) {
      expect(render(key)).toMatch(/<p role="status"[^>]*>Loading [^<]+…<\/p>/);
    }
  });

  it('labels every control', () => {
    for (const { key } of SETTINGS_TABS) {
      const html = render(key);
      for (const [, id] of html.matchAll(/<(?:input|select|textarea)[^>]* id="([^"]+)"/g)) expect(html).toContain(`<label for="${id}">`);
    }
  });
});

describe('Organization & Programs', () => {
  it('shows the profile without a way to edit it', () => {
    const html = render('organization');
    expect(text(html)).toContain('Organization profile editing is managed outside the app.');
    expect(text(html)).toContain(`Organization ID ${ORG_ID}`);
    expect(headings(html)).toEqual(['Organization profile', 'Programs']);
  });

  it('lets a program admin edit only the programs of the grant', () => {
    const items = [programSettings(), programSettings({ id: PROGRAMS[1]?.id, name: 'Autumn', slug: 'autumn', default_labor_rate_cents: 0 })];
    const html = render('organization', { permissions: { ...NOTHING, adminProgramIds: [PROGRAM_ID] } }, [items]);
    expect(buttons(html)).toEqual(['Edit', 'Delete']);
    expect(text(html)).toContain('View only');
    expect(text(html)).toContain('Only owners and admins of the organization can create programs.');
  });

  it('keeps a missing labor rate apart from a rate of zero', () => {
    const html = render('organization', {}, [[programSettings(), programSettings({ id: PROGRAMS[1]?.id, default_labor_rate_cents: 0 })]]);
    expect(html).toContain('No labor rate, so labor has no price');
    expect(html.match(/€0\.00/g)).toHaveLength(1);
  });
});

describe('Stages, Tags and Cost Presets without the role to write', () => {
  it.each(['stages', 'tags', 'costs'] as const)('%s stays readable and has no button', (key) => {
    const costs = { entries: [costEntry()], targets: { buckets: [{ id: BUCKET_ID, name: 'Posters' }], campaigns: [], links: [] } };
    const html = render(key, { permissions: NOTHING }, [key === 'costs' ? costs : []]);
    expect(buttons(html)).toEqual([]);
    expect(text(html)).toContain('Only owners, admins and marketers can');
  });
});

describe('Cost Presets', () => {
  const targets = { buckets: [{ id: BUCKET_ID, name: 'Posters' }, { id: 'b2', name: 'Email' }], campaigns: [], links: [] };

  it('says that an entry is replaced, never edited', () => {
    const html = render('costs', {}, [{ entries: [costEntry()], targets }]);
    expect(text(html)).toContain('Entries are never edited: record a new one');
    expect(buttons(html)).toEqual(['Record a cost', 'Replace', 'Withdraw']);
  });

  it('shows an uncosted bucket as a dash and an explicit zero as zero', () => {
    const html = render('costs', {}, [{ entries: [costEntry({ cash_cents: 0, loaded_cents: 0 })], targets }]);
    expect(html).toContain('€0.00');
    const uncosted = html.match(/<section[^>]*aria-label="Without a cost".*?<\/section>/)?.[0] ?? '';
    expect(text(uncosted)).toContain('Email — Uncosted');
    expect(uncosted).toContain('No cost recorded');
    expect(uncosted).not.toMatch(/Posters|0\.00/);
  });

  it('does not call an empty program free', () => {
    const html = render('costs', {}, [{ entries: [], targets: { buckets: [], campaigns: [], links: [] } }]);
    expect(text(html)).toContain('Until then every cost stays unavailable, not zero.');
    expect(html).not.toContain('0.00');
  });
});

describe('Connectors & Capabilities', () => {
  it('needs a role in the organization, and does not even start to load without one', () => {
    const html = render('connectors', { permissions: { ...NOTHING, manageProgram: true } });
    expect(text(html)).toContain('Permission required');
    expect(html).not.toContain('Loading');
    expect(buttons(html)).toEqual([]);
  });

  it('names a connection by what is stored, and a missing test as a dash', () => {
    const html = render('connectors', {}, [[connection(), connection({ last_test_status: 'failed', last_error_class: 'timeout', program_id: null })], []]);
    expect(headings(html)).toEqual(['Connections', 'API keys']);
    expect(html).toContain('Never tested');
    expect(text(html)).toContain('Whole organization Active Failed (timeout)');
  });
});

describe('API keys', () => {
  it('shows a prefix and four characters, and no way to revoke a key twice', () => {
    const key: ApiKeySettings = {
      id: '01940000-0000-7000-8009-000000000001', program_id: null, connector_id: null, key_prefix: 'ab12cd34', scope: 'query', last_four: 'wxyz',
      expires_at: null, revoked_at: null, created_at: '2026-10-01T00:00:00.000Z',
    };
    const table = (keys: ApiKeySettings[]) => renderToStaticMarkup(createElement(KeyTable, { keys, programs: PROGRAMS, connections: [], onRevoke: () => undefined }));
    expect(text(table([key]))).toContain('ab12cd34…wxyz Read reports Every program None 2026-10-01 00:00 UTC Never Active Revoke');
    expect(buttons(table([{ ...key, revoked_at: '2026-10-02T00:00:00.000Z' }]))).toEqual([]);
  });
});

describe('Roles & Access', () => {
  const assignments = [
    { user_id: USER_ID, program_id: null, role: 'owner', can_export_contacts: false },
    { user_id: OTHER_USER_ID, program_id: PROGRAM_ID, role: 'outreach', can_export_contacts: false },
  ];

  it('lists UUIDs, and offers an export answer only for outreach', () => {
    const html = render('roles', {}, [assignments]);
    expect(text(html)).toContain(`${USER_ID} (you) Whole organization Owner —`);
    expect(text(html)).toContain(`${OTHER_USER_ID} Spring Outreach No`);
  });

  it('keeps an admin away from an owner', () => {
    const html = render('roles', { permissions: { ...EVERYTHING, grantOwner: false } }, [assignments]);
    expect(text(html)).toContain('Only an owner can change this');
    expect(buttons(html)).toEqual(['Give a role', 'Change', 'Remove']);
  });

  it('shows the truth table to everybody, also without the roles', () => {
    const html = render('roles', { permissions: NOTHING });
    expect(text(html)).toContain('Permission required');
    expect(text(html)).toContain('Owner and admin never include outreach.');
    expect(text(html)).toContain('While the review window is open, contact data, exports and reminders are denied for every role.');
    expect(html.match(/<tbody>.*?<\/tbody>/)?.[0].match(/<tr>/g)).toHaveLength(6);
    expect(html.match(/403 review_window_active/g)).toHaveLength(6);
  });

  it('gives an admin of one program that program only, with a choice of programs', () => {
    const html = render('roles', { permissions: { ...NOTHING, manageProgram: true } }, [[]]);
    expect(nav(html, 'Program')).not.toBe('');
    expect(text(html)).toContain('Nobody has a role here yet.');
  });
});

describe('Privacy, Retention & Audit', () => {
  it('shows the settings, the schedule and the log in this order', () => {
    const html = render('privacy', {}, [programSettings({ review_window_active: true }), { items: [], next_cursor: null }]);
    expect(headings(html)).toEqual(['Privacy', 'Retention', 'Audit log']);
    expect(text(html)).toContain('Open, contact data is locked');
    expect(text(html)).toContain('Superseded or failed attribution runs, with their credits 30 days');
    expect(text(html)).toContain('Nothing has been logged yet.');
  });

  it('offers more entries only while there are some', () => {
    const page = (next_cursor: string | null) => render('privacy', {}, [programSettings(), { items: [entry], next_cursor }]);
    expect(buttons(page('abc'))).toContain('Load more');
    expect(buttons(page(null))).not.toContain('Load more');
    expect(text(page(null))).toContain('1 entry shown, which is all of them.');
  });

  it('keeps the log and the changes from people without the role', () => {
    const html = render('privacy', { permissions: NOTHING }, [programSettings()]);
    expect(buttons(html)).toEqual([]);
    expect(text(html)).toContain('Only owners, admins and analysts of the organization can read the audit log.');
  });

  const entry: AuditEntry = {
    id: '01940000-0000-7000-800a-000000000001', actor_type: 'user', actor_user_id: USER_ID, actor_api_key_id: null, action: 'role.changed',
    target_type: 'membership', target_id: OTHER_USER_ID, row_count: null, reason: null, metadata: { role: 'analyst' }, created_at: '2026-10-01T00:00:00.000Z',
  };
  it('says who did what, and a count that does not apply is a dash', () => {
    const html = renderToStaticMarkup(createElement(AuditTable, { entries: [entry] }));
    expect(text(html)).toContain(`2026-10-01 00:00 UTC Role changed User ${USER_ID} membership ${OTHER_USER_ID} — role: analyst`);
    expect(html).toContain('Does not apply');
  });
});

describe('Display & Presets', () => {
  it('has two radio buttons, with the current density chosen', () => {
    const html = render('display', { density: 'compact' });
    expect(html.match(/type="radio"/g)).toHaveLength(2);
    expect(html).toMatch(/<input type="radio" name="density"[^>]*value="compact"[^>]*checked=""|<input type="radio"[^>]*checked=""[^>]*value="compact"/);
    expect(text(html)).toContain('Comfortable (42 px rows, default)');
    expect(text(html)).toContain('Display density applies to this browser only; server-synced presets are not available yet.');
  });
});
