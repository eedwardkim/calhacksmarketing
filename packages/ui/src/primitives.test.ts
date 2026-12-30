import { readFileSync } from 'node:fs';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  Banner, Button, Check, EM_DASH, formatCents, formatCount, formatIdle, formatRatio, formatTimestamp, Funnel, QrIsland, ReconciliationStrip, SectionProgress,
  sectionStates, sectionSummary, steepestDrop, Table, TextField, Unavailable,
} from './index';

const html = (element: ReactElement) => renderToStaticMarkup(element);
const textOf = (markup: string) => markup.replaceAll(/<[^>]+>/g, ' ').replaceAll(/\s+/g, ' ').trim();
const sections = ['a', 'b', 'c', 'd'].map((key) => ({ key, label: `Section ${key}` }));

describe('formats', () => {
  it('never shows an unavailable value as a zero', () => {
    expect([formatCount(null), formatCents(null, 'USD'), formatRatio(null), formatTimestamp(null, 'UTC')]).toEqual([EM_DASH, EM_DASH, EM_DASH, EM_DASH]);
    expect([formatCount(0), formatCents(0, 'USD'), formatRatio(0)]).toEqual(['0', '$0.00', '0.0%']);
  });
  it.each([[0, '0h'], [71, '71h'], [72, '3d'], [95, '3d'], [96, '4d']])('shows %i idle hours as %s', (hours, text) => expect(formatIdle(hours)).toBe(text));
  it('names the time zone of a timestamp and follows daylight saving time', () => {
    expect(formatTimestamp('2026-07-01T07:05:00Z', 'America/Los_Angeles')).toBe('2026-07-01 00:05 PDT');
    expect(formatTimestamp('2026-12-01T08:05:00Z', 'America/Los_Angeles')).toBe('2026-12-01 00:05 PST');
  });
});

describe('section progress', () => {
  it.each([
    [[], ['incomplete', 'incomplete', 'incomplete', 'incomplete'], '0/4 done'],
    [['a', 'c'], ['done', 'skipped', 'done', 'incomplete'], '2/4 done · 1 skipped'],
    [['d'], ['skipped', 'skipped', 'skipped', 'done'], '1/4 done · 3 skipped'],
    [['a', 'b', 'c', 'd'], ['done', 'done', 'done', 'done'], '4/4 done'],
    [['a', 'unknown'], ['done', 'incomplete', 'incomplete', 'incomplete'], '1/4 done'],
  ])('%j', (completed, states, summary) => {
    expect(sectionStates(sections, completed)).toEqual(states);
    expect(sectionSummary(sectionStates(sections, completed))).toBe(summary);
  });
  it('says in text what the squares show', () => {
    const markup = html(createElement(SectionProgress, { sections, completed: ['a', 'c'] }));
    expect(markup.match(/data-state="skipped"/g)).toHaveLength(1);
    expect(textOf(markup)).toContain('2/4 done · 1 skipped');
  });
});

describe('Funnel', () => {
  const step = (key: string, count: number | null, rate: number | null) => ({ key, label: key, count, rate });
  it('finds the steepest drop, and none where nothing is lost or known', () => {
    expect(steepestDrop([step('a', 100, null), step('b', 80, 0.8), step('c', 20, 0.25), step('d', 10, 0.5)])).toBe(2);
    expect(steepestDrop([step('a', 100, null), step('b', 100, 1)])).toBe(-1);
    expect(steepestDrop([step('a', null, null)])).toBe(-1);
  });
  it('marks it in words and gives the reason for a missing count', () => {
    const markup = html(createElement(Funnel, { label: 'Funnel', missing: 'Too small', steps: [step('a', 10, null), step('b', 5, 0.5), step('c', null, null)] }));
    expect(markup.match(/data-steepest/g)).toHaveLength(1);
    expect(textOf(markup)).toMatch(/b 5 · 50\.0% Steepest drop c — Too small/);
  });
});

describe('ReconciliationStrip', () => {
  it('shows a level without a source as unavailable', () => {
    const markup = html(createElement(ReconciliationStrip, { total: 4, levels: [{ level: 1, label: 'Done', count: 4, pct: 100 }, { level: 2, label: 'Holdout', count: null, pct: null }] }));
    expect(textOf(markup)).toMatch(/Total accounts: 4 1\. Done 4 · 100\.0% 2\. Holdout —/);
  });
});

describe('controls', () => {
  it('connects a field with its label, hint and error', () => {
    const markup = html(createElement(TextField, { label: 'Name', hint: 'Short', error: 'Too long', name: 'name' }));
    const id = /<input[^>]* id="([^"]+)"/.exec(markup)?.[1];
    expect(markup).toContain(`<label for="${id}">Name</label>`);
    expect(markup).toContain(`aria-describedby="${id}-hint ${id}-error"`);
    expect(markup).toContain('aria-invalid="true"');
  });
  it('is no submit button unless asked', () => expect(html(createElement(Button, null, 'Close'))).toContain('type="button"'));
  it('keeps the name of a box whose label is hidden', () => expect(html(createElement(Check, { hideLabel: true, children: 'Select all' }))).toContain('<span class="wg-sr">Select all</span>'));
  it('tells everybody why a value is missing', () => expect(html(createElement(Unavailable, { reason: 'No cost' }))).toMatch(/aria-hidden="true">—<.*wg-sr">No cost</));
  it('interrupts for an error only', () => {
    expect(html(createElement(Banner, { tone: 'error', live: true, children: 'x' }))).toContain('role="alert"');
    expect(html(createElement(Banner, { tone: 'stale', live: true, children: 'x' }))).toContain('role="status"');
    expect(html(createElement(Banner, { children: 'x' }))).not.toContain('role=');
  });
});

describe('Table', () => {
  it('scrolls in a named region that the keyboard can reach', () => {
    const markup = html(createElement(Table, { label: 'Links', columns: [{ key: 'a', label: 'A', numeric: true }], children: null }));
    expect(markup).toMatch(/<div[^>]*role="region"[^>]*aria-label="Links"[^>]*tabindex="0"/i);
    expect(markup).toMatch(/<th scope="col" data-numeric="true">A<\/th>/);
  });
});

describe('QrIsland', () => {
  it('has a text alternative and one link per download', () => {
    const downloads = [{ label: 'PNG', href: '/a', filename: 'a.png' }, { label: 'SVG', href: '/b', filename: 'b.svg' }];
    const markup = html(createElement(QrIsland, { preview: '/p', alt: 'QR code for Posters', downloads }));
    expect(markup).toContain('alt="QR code for Posters"');
    expect(markup.match(/<a /g)).toHaveLength(2);
  });
});

describe('primitives.css', () => {
  const css = readFileSync(new URL('./primitives.css', import.meta.url), 'utf8').replaceAll(/\/\*[\s\S]*?\*\//g, '');
  it('takes every colour from the tokens, except the veil behind a dialog', () => {
    const colours = css.replace(/::backdrop\s*\{[^}]*\}/g, '');
    expect(colours.match(/#[0-9a-f]{3,8}\b|rgba?\(/gi)).toBeNull();
  });
  it('has no shadow, and no motion for people who asked for none', () => {
    expect(css.match(/box-shadow:(?!\s*none)/g)).toBeNull();
    expect(css.match(/(?:transition|animation):(?!\s*none)/g) ?? []).toEqual([]);
  });
  it('sets both densities', () => {
    expect(css).toMatch(/\[data-density=['"]compact['"]\]/);
    expect(css).toContain('--wg-row');
  });
});
