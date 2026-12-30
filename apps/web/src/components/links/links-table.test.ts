import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { InspectorDetails } from './inspector';
import { linkBody } from './link-form';
import { LinksTable, type TableLabels } from './links-table';
import { buildTableView, type RowView, type TableOptions } from './model';
import { inspectorDetails, mixedTable } from './testing';

const options: TableOptions = { view: 'last', basis: 'loaded' };
const labels: TableLabels = { goal: 'Submitted', view: 'Last touch', basis: 'Loaded', currency: 'USD', hasRun: true };
const nothing = () => undefined;

const render = (props: Partial<Parameters<typeof LinksTable>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(LinksTable, { view: buildTableView(mixedTable(), options), labels, group: null, canWrite: true, selectedId: null, onInspect: nothing, onPromote: nothing, ...props }),
  );
const textOf = (html: string) => html.replaceAll(/<[^>]+>/g, ' ').replaceAll(/\s+/g, ' ').trim();
const rowsOf = (html: string) => html.match(/<tr[^>]*data-row-kind[\s\S]*?<\/tr>/g) ?? [];
const rowWith = (html: string, text: string) => rowsOf(html).find((row) => textOf(row).includes(text)) ?? '';
const cell = (row: string, column: string) => textOf(new RegExp(`data-column="${column}"[^>]*>([\\s\\S]*?)</t[dh]>`).exec(row)?.[1] ?? '');

describe('LinksTable', () => {
  it('has seven columns', () => expect(render().match(/<th[^>]*scope="col"/g)).toHaveLength(7));

  it('says which touch the goal column counts, and why a ratio is missing', () => {
    expect(textOf(render())).toContain('Submitted last touch');
    const first = render({ view: buildTableView(mixedTable(), { ...options, view: 'first' }), labels: { ...labels, view: 'First touch' } });
    expect(textOf(first)).toContain('Submitted first touch');
    expect(cell(rowWith(first, 'Posters'), 'conversion')).toContain('Only available for last touch');
    expect(cell(rowWith(render({ labels: { ...labels, hasRun: false } }), 'Unattributed'), 'conversion')).not.toContain('No starts to compare with');
  });

  it('shows mixed clicks side by side, never added', () => {
    const html = render();
    expect(cell(rowWith(html, 'Posters'), 'clicks')).toBe('100 edge · 40 origin');
    expect(cell(rowWith(html, 'Total'), 'clicks')).toBe('107 edge · 45 origin');
    expect(textOf(html)).not.toMatch(/\b(140|152)\b/);
  });

  it('says that ratios of a mixed bucket cover all measured goals', () => {
    const row = rowWith(render(), 'Posters');
    expect(cell(row, 'conversion')).toContain('All measured goals');
    expect(cell(row, 'cost_per_goal')).toContain('All measured goals');
  });

  it('keeps segments above placements and hides both until the bucket is opened', () => {
    const below = rowsOf(render()).slice(1, 5);
    expect(below.map((row) => cell(row, 'label'))).toEqual(['Edge redirect', 'Origin arrival', 'No click tracking', 'Library door']);
    expect(below.every((row) => /^<tr[^>]* hidden=""/.test(row))).toBe(true);
  });

  it('never shows a missing cost as zero', () => {
    const cost = cell(rowWith(render(), 'Newsletter'), 'cost_per_goal');
    expect(cost).toContain('—');
    expect(cost).not.toContain('$');
  });

  it('labels the total with the number of costed buckets', () => {
    expect(cell(rowWith(render(), 'Total'), 'cost_per_goal')).toBe('$15.00 (1 of 2 buckets costed)');
  });

  it('pins Unattributed and the total to the footer, without a link or an action', () => {
    const footer = /<tfoot[\s\S]*<\/tfoot>/.exec(render())?.[0] ?? '';
    expect(rowsOf(footer).map((row) => cell(row, 'label'))).toEqual(['Unattributed', 'Total']);
    expect(footer).not.toMatch(/<a |<button type="button" class="links-inspect"|\/api\/qr/);
    expect(textOf(render())).not.toMatch(/\bDirect\b(?! link)/);
  });

  it('offers a promotion only to people who may create links', () => {
    expect(cell(rowWith(render(), 'Unregistered link'), 'link')).toContain('Promote to placement');
    expect(render({ canWrite: false })).not.toContain('Promote to placement');
  });

  it('filters by group and keeps the residual and the total', () => {
    const html = render({ group: 'Email' });
    expect(rowsOf(html).map((row) => cell(row, 'label'))).toEqual(expect.arrayContaining([expect.stringContaining('Newsletter'), 'Unattributed', 'Total']));
    expect(html).not.toContain('Posters');
    expect(html).toContain('the total cover every group');
    expect(render()).not.toContain('cover every group');
  });
});

describe('InspectorDetails', () => {
  const view = buildTableView(mixedTable(), options);
  const table = mixedTable();
  const show = (row: RowView) =>
    renderToStaticMarkup(
      createElement(InspectorDetails, {
        orgId: '01940000-0000-7000-8000-000000000001', row, goal: 'submitted', view: 'last', basis: 'loaded', timezone: 'America/Los_Angeles', labels, canWrite: true,
        onClose: nothing, onChanged: nothing, details: inspectorDetails(table.rows[0] ?? expect.fail('no row')),
      }),
    );
  const [posters, newsletter] = view.buckets;

  it('offers exactly three QR downloads', () => {
    const html = show(posters?.row ?? expect.fail('no row'));
    const links = [...html.matchAll(/<a [^>]*href="([^"]*\/api\/qr\/[^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map(([, href = '', label = '']) => [textOf(label), href.replaceAll('&amp;', '&')]);
    expect(links.map(([label]) => label)).toEqual(['Download PNG — Digital (1024px)', 'Download PNG — Print (2048px, ECC Q)', 'Download SVG (Vector, ECC Q)']);
    expect(links[1]?.[1]).toMatch(/format=png&size=2048&ecc=Q/);
  });

  it('shows no QR code for a direct link', () => {
    const html = show(newsletter?.placements[0] ?? expect.fail('no row'));
    expect(html).not.toContain('/api/qr/');
  });

  it('shows both touches, the formula, the note and the two kinds of freshness', () => {
    const text = textOf(show(posters?.row ?? expect.fail('no row')));
    for (const part of ['First touch 10', 'Last touch 20', 'Loaded $100.00 + $150.00 + $50.00', '20 last touch goals', '$15.00', 'Manual note (unverified)', 'Last click', 'Last conversion sync', 'Version 1 (current)']) {
      expect(text).toContain(part);
    }
  });

  it('has no CPC, CTR or click-to-start over mixed origins', () => {
    const text = textOf(show(posters?.row ?? expect.fail('no row')));
    expect(text).toMatch(/CPC —.*CTR —.*Click-to-start —/);
  });

  it('names the click origin and the cost basis of a cost per click', () => {
    const row = { ...(posters?.row ?? expect.fail('no row')), clickMode: 'edge' as const, cpcCents: 125 };
    expect(textOf(show(row))).toContain('CPC (edge clicks, loaded cost) $1.25');
  });

  it('says where its numbers come from', () => {
    expect(textOf(show(posters?.row ?? expect.fail('no row')))).toMatch(/Where these numbers come from: (Own records|Measured at the (edge|origin))/);
  });
});

describe('linkBody', () => {
  const form = (values: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries({ source_bucket_id: 'b', label: ' Door ', destination_id: 'd', host_id: 'h', published_form: 'wrapped', manual_note: '', ...values })) data.set(name, value);
    return data;
  };
  it('schedules short links only and leaves out an empty note', () => {
    expect(linkBody('p', form({}), false)).toEqual({
      program_id: 'p', source_bucket_id: 'b', label: 'Door', destination_id: 'd', published_form: 'wrapped', host_id: 'h', schedule_json: { open: { destination_id: 'd' } },
    });
    const direct = linkBody('p', form({ published_form: 'direct' }), false);
    expect(Object.keys(direct)).toEqual(['program_id', 'source_bucket_id', 'label', 'destination_id', 'published_form']);
  });
  it('sends creative tags only when somebody chose them', () => {
    expect(linkBody('p', form({ angle_tag_id: 't', format_tag_id: '' }), false)).toMatchObject({ angle_tag_id: 't' });
    expect(linkBody('p', form({ angle_tag_id: '', format_tag_id: '' }), false)).not.toHaveProperty('format_tag_id');
  });
  it('adds the tag pair for a promotion', () => {
    expect(linkBody('p', form({ utm_source: 'flyer', utm_medium: 'print' }), true)).toMatchObject({ utm_source: 'flyer', utm_medium: 'print' });
  });
});
