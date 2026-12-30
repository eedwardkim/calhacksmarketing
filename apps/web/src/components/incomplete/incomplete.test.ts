import type { IncompleteBrowserItem, IncompleteBrowserPageDto } from '@waggle/contracts/dtos';
import { IncompleteBrowserPageDtoSchema, ReminderRequestDtoSchema } from '@waggle/contracts/dtos';
import { computeReconciliationStrip } from '@waggle/metrics';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { IncompleteExportSchema, IncompleteQuerySchema } from '../../app/api/incomplete/request';
import { decodeSource, encodeSource, listBody, NO_FILTERS, sourceOptions } from './filters';
import { decideGate, type GateInput } from './gate';
import { IncompleteScreen } from './incomplete-screen';
import { PeoplePage } from './people-table';
import { reminderSettings } from './reminders-modal';

const PROGRAM = '01940000-0000-7000-8002-000000000001';
const lookup = { supports_incomplete_pii_lookup: true };
const open: GateInput = { manifests: [lookup], denial: null, exportDenial: null, binding: { status: 'bound', supportsReminders: true } };
const textOf = (html: string) => html.replaceAll(/<[^>]+>/g, ' ').replaceAll(/\s+/g, ' ').replaceAll('&gt;', '>').replaceAll('&lt;', '<').trim();

describe('decideGate', () => {
  it('offers people, export and reminders when everything allows it', () => {
    expect(decideGate(open)).toEqual({ kind: 'people', canExport: true, canRemind: true });
    expect(decideGate({ ...open, exportDenial: 'export_not_granted', binding: { status: 'bound', supportsReminders: false } })).toEqual({
      kind: 'people', canExport: false, canRemind: false,
    });
  });

  it.each([
    ['no connector offers the lookup', { manifests: [{ supports_incomplete_pii_lookup: false }], denial: 'no_outreach_role' }, /connector of this program does not offer/],
    ['the review window is open', { denial: 'review_window_active' }, /review window is open.*every role/],
    ['somebody is outreach and reviewer', { denial: 'role_conflict' }, /both the outreach and the reviewer role/],
    ['an owner has no outreach role', { denial: 'no_outreach_role' }, /not even owner or admin/],
    ['no origin is bound', { binding: { status: 'origin_binding_unset' } }, /^Live participant lookup is not bound to an approved origin connection for this program\.$/],
    ['another origin is bound', { binding: { status: 'origin_binding_denied' } }, /^Live participant lookup is not bound to an approved origin connection for this program\.$/],
  ] satisfies [string, Partial<GateInput>, RegExp][])('shows totals only when %s', (_name, patch, reason) => {
    expect(decideGate({ ...open, ...patch })).toEqual({ kind: 'aggregate_only', reason: expect.stringMatching(reason) });
  });
});

describe('filters', () => {
  it('sends bodies that the routes accept', () => {
    const filters = { stage: 'started', minIdleHours: 48, source: 'campus_flyers' };
    expect(IncompleteQuerySchema.parse(listBody(PROGRAM, filters, { cursor: 'abc' }))).toMatchObject({ stage_key: 'started', min_idle_hours: 48, source_bucket_key: 'campus_flyers', cursor: 'abc' });
    expect(IncompleteExportSchema.safeParse(listBody(PROGRAM, NO_FILTERS, { reason: 'Weekly outreach call' })).success).toBe(true);
  });
  it('tells all sources and no source apart', () => {
    expect(listBody(PROGRAM, NO_FILTERS)).toEqual({ program_id: PROGRAM });
    expect(listBody(PROGRAM, { ...NO_FILTERS, source: null })).toEqual({ program_id: PROGRAM, source_bucket_key: null });
    const options = sourceOptions([{ key: 'null', name: 'Odd key' }]);
    expect(options.map(({ value }) => decodeSource(value))).toEqual([undefined, 'null', null]);
    expect(new Set(options.map(({ value }) => value)).size).toBe(3);
    expect(decodeSource(encodeSource('campus_flyers'))).toBe('campus_flyers');
  });
});

describe('reminderSettings', () => {
  const form = (values: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries({ template_key: 'finish_form', campaign_key: 'week-3', holdout_percent: '10', max_recipients: '200', ...values })) data.set(name, value);
    return data;
  };
  const valid = (settings: object) =>
    ReminderRequestDtoSchema.parse({ idempotency_key: '01940000-0000-7000-8000-0000000000aa', dry_run: true, ...settings });

  it('follows stage and idle time, never the source', () => {
    const settings = reminderSettings(form({}), { stage: 'started', minIdleHours: 48, source: 'campus_flyers' });
    expect(valid(settings)).toMatchObject({ stage_key: 'started', min_idle_hours: 48, holdout_percent: 10, max_recipients: 200 });
    expect(JSON.stringify(settings)).not.toContain('campus_flyers');
  });
  it('holds nobody out of a final deadline', () => {
    expect(valid(reminderSettings(form({ is_final_deadline: 'on' }), NO_FILTERS))).toMatchObject({ is_final_deadline: true, holdout_percent: 0 });
  });
});

const person = (patch: Partial<IncompleteBrowserItem> = {}): IncompleteBrowserItem => ({
  email: 'person-1@example.invalid', first_name: 'Synthetic', stage_key: 'started', completed_section_keys: ['a', 'c'], total_sections: 4, furthest_section_label: 'Third',
  last_active_at_hour: '2026-10-01T09:00:00Z', idle_hours: 71, source_bucket_key: 'campus_flyers', source_bucket_label: 'Campus posters', placement_ref_code: 'K3M9X2P',
  attribution_label: 'Last touch', warmth_tier: 'stalled_deep', ...patch,
});
const stages = [{ key: 'started', label: 'Started', sections: ['a', 'b', 'c', 'd'].map((key) => ({ key, label: key.toUpperCase() })) }];

const showPage = (patch: Partial<IncompleteBrowserPageDto> = {}, selected: number[] = []) => {
  const page = IncompleteBrowserPageDtoSchema.parse({
    items: [person(), person({ email: 'person-2@example.invalid', idle_hours: 72, warmth_tier: null, source_bucket_key: null, source_bucket_label: null, placement_ref_code: undefined, attribution_label: 'Unattributed' })],
    next_cursor: null, snapshot_at: '2026-10-04T09:00:00Z', loaded_count: 2, total_incomplete_estimate: 2, is_partial_scan: false, ...patch,
  });
  return renderToStaticMarkup(createElement(PeoplePage, { page, timezone: 'America/Los_Angeles', stages, selected: new Set(selected), onSelect: () => undefined }));
};

describe('PeoplePage', () => {
  it('shows progress, exact hours below 72, source and the warmth slug', () => {
    const html = showPage();
    const text = textOf(html);
    for (const part of ['person-1@example.invalid', '2/4 done · 1 skipped', '71h', 'stalled_deep', 'Campus posters', 'K3M9X2P', 'Last touch', '3d', 'Unattributed']) expect(text).toContain(part);
    expect([...html.matchAll(/data-state="(\w+)"/g)].slice(0, 4).map(([, state]) => state)).toEqual(['done', 'skipped', 'done', 'incomplete']);
  });
  it('falls back to numbers when the origin counts other sections', () => {
    const html = showPage({ items: [person({ total_sections: 6 })] });
    expect(textOf(html)).toContain('2/6 done');
    expect(html).not.toContain('data-state');
  });
  it('says how far the scan went whenever it is partial, and only then', () => {
    expect(textOf(showPage({ is_partial_scan: true, loaded_count: 1000, total_incomplete_estimate: 2400 }))).toContain('Filtered across 1,000 loaded records (scan cap: 1,000)');
    expect(textOf(showPage())).not.toContain('scan cap');
  });
  it('selects this page only', () => {
    expect(textOf(showPage())).toContain('Select all people on this page');
    expect(textOf(showPage({}, [0]))).toContain('1 selected on this page');
  });
});

describe('IncompleteScreen', () => {
  const account = { has_terminal_conversion: false, is_withdrawn_declined_or_reversed: false, is_opted_out: false, is_holdout: false, is_cooldown_or_excluded: false, last_active_at: null };
  const asOf = '2026-10-04T09:00:00.000Z';
  const strip = computeReconciliationStrip([account, { ...account, has_terminal_conversion: true }, { ...account, last_active_at: asOf }], asOf);
  const show = (gate: Parameters<typeof IncompleteScreen>[0]['data']['gate']) =>
    renderToStaticMarkup(
      createElement(IncompleteScreen, { orgId: '01940000-0000-7000-8000-000000000001', programId: PROGRAM, timezone: 'America/Los_Angeles', data: { gate, strip, asOf, stages, buckets: [] } }),
    );

  it('lists eight levels in order that add up to the total', () => {
    const html = show({ kind: 'aggregate_only', reason: 'Totals.' });
    const labels = [...html.matchAll(/wg-strip-label">([^<]*(?:<!-- -->[^<]*)*)</g)].map(([, label = '']) => label.replaceAll('<!-- -->', '').replaceAll('&gt;', '>').replaceAll('&lt;', '<'));
    expect(labels).toEqual([
      '1. Terminal / Completed', '2. Withdrawn / Declined / Reversed', '3. Opted-out', '4. Holdout', '5. Cooldown / Excluded', '6. Stalled (>48h)', '7. Active (<=48h)', '8. Account Only',
    ]);
    const shares = [...textOf(html).matchAll(/· (\d+\.\d)%/g)].map(([, share]) => Number(share));
    expect(shares).toHaveLength(8);
    expect(shares.reduce((sum, share) => sum + share, 0)).toBeCloseTo(100);
  });
  it('offers nothing about people while only totals are allowed', () => {
    const html = show({ kind: 'aggregate_only', reason: 'Totals.' });
    expect(html).toContain('Totals.');
    expect(html).not.toMatch(/Export CSV|Send reminders|<select|<table/);
  });
  it('offers export and reminders only where they are allowed', () => {
    expect(show({ kind: 'people', canExport: true, canRemind: true })).toMatch(/Export CSV[\s\S]*Send reminders/);
    expect(show({ kind: 'people', canExport: false, canRemind: false })).not.toMatch(/Export CSV|Send reminders/);
  });
});
