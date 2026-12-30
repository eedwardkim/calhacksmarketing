import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CreativeTags, type CreativeTagsData, type TagResult } from './creative-tags';
import { CycleSeal, type CycleSealData, type SealedRollup } from './cycle-seal';
import { Retention, type RetentionData } from './retention';
import { learningsTabLinks, learningsTabOf } from './tabs';

const visible = (html: string) => html.replace(/<span class="wg-sr">[^<]*<\/span>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const rowOf = (html: string, label: string) => html.match(new RegExp(`<tr><th scope="row">${label}.*?</tr>`))?.[0] ?? '';
const PROGRAM = '01940000-0000-7000-8002-000000000001';
const ORG = '01940000-0000-7000-8000-000000000001';

describe('tabs', () => {
  it('are links that keep the organization, with one current', () => {
    expect(learningsTabLinks(PROGRAM, ORG, 'creative')).toEqual([
      { href: `/programs/${PROGRAM}/learnings?org_id=${ORG}&tab=retention`, label: 'Retention & Referrals', current: false },
      { href: `/programs/${PROGRAM}/learnings?org_id=${ORG}&tab=creative`, label: 'Creative Tags', current: true },
      { href: `/programs/${PROGRAM}/learnings?org_id=${ORG}&tab=seal`, label: 'Cycle Seal', current: false },
    ]);
  });

  it('open the first one for anything unknown', () => {
    expect([undefined, 'seal', 'nothing'].map(learningsTabOf)).toEqual(['retention', 'seal', 'retention']);
  });
});

describe('retention', () => {
  const render = (data: RetentionData | null) => renderToStaticMarkup(createElement(Retention, { data }));

  it('has one exact sentence for a program without rows', () => {
    const html = render(null);
    expect(html).toContain('<p class="wg-empty">No cohort retention or referral rows have been computed for this program yet.</p>');
    expect(html).not.toContain('<table');
  });

  it('shows counts, and a dash with its reason for a small group', () => {
    const html = render({
      columns: [{ key: 'people', label: 'People' }, { key: 'stage:purchased', label: 'Purchased' }],
      rows: [
        { key: 'first_time', label: 'First time', cells: [{ count: 1240 }, { count: null, withheld: 'complementary' }] },
        { key: 'returning', label: 'Returning', cells: [{ count: 60 }, { count: null, withheld: 'small_sample' }] },
      ],
      total: { key: 'total', label: 'Total', cells: [{ count: 1300 }, { count: 90 }] },
    });
    expect(visible(rowOf(html, 'First time'))).toContain('First time 1,240 —');
    expect(rowOf(html, 'Returning')).toContain('Insufficient sample (n &lt; 10)');
    expect(visible(html.match(/<tfoot>.*<\/tfoot>/)?.[0] ?? '')).toContain('Total 1,300 90');
  });
});

describe('creative tags', () => {
  const tag = (label: string, overrides: Partial<TagResult> = {}): TagResult => ({
    tagId: `tag-${label}`, label, deprecated: false, links: 2,
    clicks: { edge_clicks: 100, origin_arrivals: 40, click_origin_mode: 'mixed' }, conversions: { count: 25 }, ...overrides,
  });
  const data = (tags: TagResult[], overrides: Partial<CreativeTagsData> = {}): CreativeTagsData => ({
    goalLabel: 'Submitted', missing: null, dimensions: [{ dimension: 'angle', tags }, { dimension: 'format', tags: [] }], ...overrides,
  });
  const render = (value: CreativeTagsData) => renderToStaticMarkup(createElement(CreativeTags, { data: value }));

  it('always says that only child links count', () => {
    for (const missing of [null, 'locked', 'no_goal', 'no_run'] as const) {
      expect(render(data([], { missing }))).toContain('Only child links are counted here. The default link of a source bucket carries no tag');
    }
  });

  it('keeps the click origins apart and ranks nothing', () => {
    const html = render(data([tag('Prizes'), tag('Speed', { conversions: { count: null, withheld: 'small_sample' }, deprecated: true })]));
    expect(visible(rowOf(html, 'Prizes'))).toContain('Prizes 2 100 edge · 40 origin 25');
    expect(html).not.toContain('140');
    expect(visible(rowOf(html, 'Speed'))).toContain('(deprecated) 2 100 edge · 40 origin Insufficient sample (n &lt; 10)');
    expect(html).toContain('Submitted (last touch)');
    expect(html).toContain('This program has no format tags yet.');
    expect(html).not.toMatch(/winner|best|lift|rank/i);
  });

  it('tells a tag without links from one without clicks', () => {
    const none = { edge_clicks: 0, origin_arrivals: 0, click_origin_mode: 'none' } as const;
    const html = render(data([tag('Unused', { links: 0, clicks: none }), tag('Quiet', { clicks: none })]));
    expect(visible(rowOf(html, 'Unused'))).toContain('Unused 0 — —');
    expect(rowOf(html, 'Unused')).toContain('No child link carries this tag');
    expect(visible(rowOf(html, 'Quiet'))).toContain('No clicks yet');
  });

  it('is locked in mode M0, and unavailable before the first run', () => {
    const locked = render(data([tag('Prizes', { conversions: null })], { missing: 'locked' }));
    expect(locked).toContain('Comparing creatives by person-level outcome is locked in mode M0.');
    expect(rowOf(locked, 'Prizes')).toContain('Locked in mode M0');
    const early = render(data([tag('Prizes', { conversions: null })], { missing: 'no_run' }));
    expect(early).not.toContain('mode M0');
    expect(visible(early)).toContain('No attribution run yet');
    expect(visible(rowOf(early, 'Prizes'))).toContain('100 edge · 40 origin —');
  });
});

describe('cycle seal', () => {
  const checksum = 'a1'.repeat(32);
  const rollup: SealedRollup = {
    id: '01940000-0000-7000-8010-000000000001', sealed_at: '2026-12-01T09:00:00.000Z', checksum_sha256: checksum, provenance: 'first_party',
    metrics: [{ metric_key: 'credit_micros', dimensions: ['source_bucket'], values: 12, withheld: 3 }],
  };
  const render = (data: CycleSealData, programSealedAt: string | null = null, timezone = 'America/Los_Angeles') =>
    renderToStaticMarkup(createElement(CycleSeal, { orgId: ORG, programId: PROGRAM, data, programSealedAt, timezone }));
  /** The text that the export button points to, or null when the button can be used. */
  const exportNote = (html: string) => {
    const [button = ''] = html.match(/<button[^>]*>(?=Export sealed CSV)/g) ?? [];
    expect(button).not.toBe('');
    if (!button.includes('disabled')) return null;
    expect(button).toContain('aria-disabled="true"');
    const id = button.match(/aria-describedby="([^"]+)"/)?.[1];
    return html.match(new RegExp(`<span id="${id}"[^>]*>([^<]*)</span>`))?.[1];
  };

  it('has one exact sentence before the seal, and offers no way to seal', () => {
    const html = render({ sealed: false, rollups: [] });
    expect(html).toContain('<p class="wg-empty">This cycle has not been sealed yet.</p>');
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(exportNote(html)).toBe('Not available until this cycle is sealed.');
  });

  it('shows when it was sealed, with what checksum, and what is inside', () => {
    const html = render({ sealed: true, rollups: [rollup] }, rollup.sealed_at);
    expect(html).not.toContain('has not been sealed');
    expect(html).toContain('2026-12-01 01:00 PST');
    expect(html).toContain(checksum);
    expect(html).toContain('first_party');
    expect(visible(rowOf(html, 'credit_micros'))).toContain('credit_micros source_bucket 12 3');
    expect(exportNote(html)).toBeNull();
    expect(html).not.toContain('route handoff');
    expect(render({ sealed: true, rollups: [rollup] }, null, 'Europe/Berlin')).toMatch(/2026-12-01 10:00 /);
  });

  it('does not pass over rows it cannot show or read, or a seal without rows', () => {
    expect(render({ sealed: true, rollups: [] })).toContain('The sealed rows come from a source that must not be shown here.');
    expect(render({ sealed: true, rollups: [{ ...rollup, metrics: null }] })).toContain('The contents of this seal cannot be read.');
    expect(render({ sealed: false, rollups: [] }, rollup.sealed_at)).toContain('but it has no sealed rows');
  });

  it('exports nothing that the page cannot show', () => {
    for (const rollups of [[], [{ ...rollup, metrics: null }], [rollup, { ...rollup, metrics: null }]]) {
      expect(exportNote(render({ sealed: true, rollups }))).toBe('Not available, because the sealed rows cannot be shown.');
    }
  });
});
