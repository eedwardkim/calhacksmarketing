import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AttributionRun } from './links-screen';

const render = (props: Partial<Parameters<typeof AttributionRun>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(AttributionRun, {
      orgId: '01940000-0000-7000-8001-000000000001', programId: '01940000-0000-7000-8002-000000000001', timezone: 'America/Los_Angeles',
      run: { asOf: '2026-10-03T09:30:00.000Z', isStale: false }, windowDays: 30, canRun: true, onDone: () => undefined, ...props,
    }),
  );
const stale = { asOf: '2026-10-03T09:30:00.000Z', isStale: true };

describe('AttributionRun', () => {
  it.each([['before the first run', null], ['after a run', undefined], ['once the run is out of date', stale]])('offers a run %s', (_, run) => {
    expect(render(run === undefined ? {} : { run })).toMatch(/<button[^>]*>Run attribution<\/button>/);
  });

  it('dates the run in the time zone of the program', () => {
    expect(render()).toContain('come from the attribution run of 2026-10-03 02:30 PDT.');
    expect(render()).not.toContain('out of date');
  });

  it('says when the numbers are out of date, and which of them', () => {
    const html = render({ run: stale });
    expect(html).toContain('data-tone="stale"');
    expect(html).toContain('Conversion and cost-per-goal columns are out of date. They come from the attribution run of 2026-10-03 02:30 PDT');
    expect(html).toContain('Clicks and costs are current.');
  });

  it('tells readers and those of a sealed cycle the same, without the button', () => {
    const html = render({ run: stale, canRun: false });
    expect(html).toContain('out of date');
    expect(html).not.toContain('<button');
  });
});
