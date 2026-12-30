import { applySuppression } from '@waggle/metrics';
import { OverviewDtoSchema } from '@waggle/contracts/dtos';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { type OverviewData, OverviewScreen } from './overview-screen';
import { creditRow, dollarOverview, euroOverview, withOverview } from './testing';

const render = (data: OverviewData, orgParam: string | null = null) => renderToStaticMarkup(createElement(OverviewScreen, { data, orgParam }));
/** What a person reads, without the text for assistive technology and with one space between the pieces. */
const visible = (html: string) => html.replace(/<span class="wg-sr">[^<]*<\/span>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const rowOf = (html: string, label: string) => html.match(new RegExp(`<tr><th scope="row">${label}</th>.*?</tr>`))?.[0] ?? '';
const partOf = (html: string, title: string) => html.match(new RegExp(`<section[^>]*aria-label="${title}".*?</section>`))?.[0] ?? '';
const health = (data: OverviewData, overrides: Partial<OverviewData['overview']['data_health']>) =>
  partOf(render(withOverview(data, { data_health: { ...data.overview.data_health, ...overrides } })), 'Data Health');

const TENANTS = [{ name: 'dollar', data: dollarOverview }, { name: 'euro', data: euroOverview }];

describe.each(TENANTS)('the $name tenant', ({ data }) => {
  it('is a shape the server can send', () => {
    expect(OverviewDtoSchema.safeParse(data.overview).success).toBe(true);
  });

  it('has its sections in order, without the audiences it does not have', () => {
    expect([...render(data).matchAll(/<h2>(.*?)<\/h2>/g)].map(([, title]) => title)).toEqual(['Now', 'Pace &amp; Funnel', 'Attribution', 'Data Health']);
  });

  it('never invents money, and never names the residual anything else', () => {
    const html = render(data);
    expect(html).not.toMatch(/[$€]|Direct/);
    expect(rowOf(html, 'Unattributed')).not.toBe('');
    expect(rowOf(html, 'Unattributed')).not.toContain('<a');
  });
});

describe('now', () => {
  it('names both click origins and never their sum', () => {
    const text = visible(partOf(render(dollarOverview), 'Now'));
    expect(text).toContain('5,200 edge · 1,300 origin');
    expect(text).not.toContain('6,500');
    expect(text).toContain('Goal conversions: Submitted 1,204');
    expect(text).toContain('2026-10-03 03:00 PDT');
  });

  it('shows the cost of the whole program with its basis, and where the numbers come from', () => {
    const cost = {
      status: 'preset' as const, cash_cents: 40_000, labor_cents: 5_000, in_kind_cents: 0, loaded_cents: 45_000, currency: 'USD', partial_cost: true, actual_partial: false,
    };
    const text = visible(partOf(render(withOverview(dollarOverview, { cost })), 'Now'));
    expect(text).toContain('Program cost, loaded $450.00 Preset Partial');
    expect(text).toContain('Cash $400.00. The program cost includes shared overhead');
    expect(text).toContain('Own records');
    expect(partOf(render(dollarOverview), 'Now')).toContain('No cost recorded');
  });

  it('shows what it does not know as a dash with a reason', () => {
    const html = partOf(render(euroOverview), 'Now');
    expect(visible(html)).toContain('No click tracking');
    expect(html).toContain('No event has arrived yet');
    expect(visible(html)).not.toContain('0');
  });
});

describe('goal choice', () => {
  it('is a labelled GET form that keeps the organization', () => {
    const html = render(dollarOverview, dollarOverview.overview.program_id);
    expect(html).toMatch(/<form [^>]*method="get"/);
    expect(html).toContain(`<input type="hidden" name="org_id" value="${dollarOverview.overview.program_id}"/>`);
    expect(html).toMatch(/<label for="([^"]+)">Goal<\/label><select[^>]*name="goal"[^>]*id="\1"/);
    expect(html).toContain('<option value="submitted" selected="">Submitted</option>');
    expect(render(dollarOverview)).not.toContain('org_id');
  });

  it('says so when the goal in the address does not exist', () => {
    expect(render(dollarOverview)).not.toContain('no such goal');
    expect(render({ ...dollarOverview, unknownGoal: true })).toContain('This program has no such goal. You see its primary goal, Submitted.');
  });

  it('works for a program without a goal and without stages', () => {
    const none = { ...withOverview(euroOverview, { goal_stage_key: null, funnel: [] }), goals: [] };
    const html = render(none);
    expect(html).not.toContain('<form');
    expect(html).toContain('This program has no funnel stages yet.');
    expect(html).toContain('Choose a goal to see its credit.');
  });
});

describe('funnel', () => {
  it('marks the steepest drop and says why a step has no count', () => {
    const html = partOf(render(dollarOverview), 'Pace &amp; Funnel');
    expect(html).toContain('Steepest drop');
    expect(visible(html)).toContain('1,204 · 50.0%');
    expect(html).toMatch(/Checked in[\s\S]*Not shown, because the group is too small/);
    expect(html).toContain('fewer than 10 people have reached a stage');
    expect(html).not.toContain('No attribution run yet');
  });

  it('keeps every step in order while all of them are too small', () => {
    const html = partOf(render(euroOverview), 'Pace &amp; Funnel');
    expect(html.match(/Not shown, because the group is too small/g)).toHaveLength(2);
    expect(html).not.toContain('Steepest drop');
  });
});

describe('attribution', () => {
  it('puts both views side by side in whole conversions and flags what depends on the view', () => {
    const html = partOf(render(dollarOverview), 'Attribution');
    expect(visible(html)).toMatch(/Source First touch Last touch Notes/);
    expect(visible(rowOf(html, 'Campus posters'))).toContain('Campus posters 700 350 Model-sensitive Mixed integrity');
    expect(html).toContain('data-tone="model-sensitive"');
    expect(visible(rowOf(html, 'Unattributed'))).toContain('504 854');
    expect(html).toContain('Neither view is the ranking.');
    expect(html).toContain('up to 30 days before');
  });

  it('dates its run, and says when the credit is out of date', () => {
    const { run } = dollarOverview;
    const current = partOf(render(dollarOverview), 'Attribution');
    expect(current).toContain('It comes from the attribution run of 2026-10-03 02:30 PDT.');
    expect(current).not.toContain('out of date');
    const late = partOf(render({ ...dollarOverview, run: run && { ...run, isStale: true } }), 'Attribution');
    expect(late).toMatch(/data-tone="stale"><p>This credit is out of date/);
    expect(late).toContain('It comes from the attribution run of 2026-10-03 02:30 PDT.');
    expect(partOf(render(euroOverview), 'Attribution')).not.toMatch(/out of date|attribution run of/);
  });

  it('tells a missing run from a small group and from a zero', () => {
    expect(rowOf(render(euroOverview), 'Newsletter')).toContain('No attribution run yet');
    const small = render(withOverview(dollarOverview, { attribution: [creditRow('Radio', null, 0)] }));
    expect(rowOf(small, 'Radio')).toContain('the group is too small');
    expect(visible(rowOf(small, 'Radio'))).toMatch(/— 0 /);
    expect(small).not.toContain('No attribution run yet');
  });
});

describe('data health', () => {
  it('shows the worst gap with its numbers', () => {
    const text = visible(partOf(render(dollarOverview), 'Data Health'));
    expect(text).toContain('The gap is above 1%');
    expect(text).toContain('Active at the origin 1,230 Active here 1,204 Gap 2.1%');
  });

  it('shows only the status of a small group, and no zero', () => {
    const html = partOf(render(euroOverview), 'Data Health');
    expect(html).toContain('The gap is above 5%');
    expect(visible(html)).toContain('Active at the origin — Active here — Gap —');
    expect(html).toContain('Insufficient sample (n &lt; 10). Only the status is shown.');
  });

  it('has a zero gap when there is one, and no gap without a baseline', () => {
    const zero = health(dollarOverview, { reconciliation: { status: 'ok', suppressed: false, origin_active: 40, core_active: 40, delta_pct: 0 } });
    expect(visible(zero)).toContain('Gap 0.0%');
    const none = health(dollarOverview, {
      reconciliation: { status: 'unavailable', suppressed: false, origin_active: null, core_active: 12, delta_pct: null },
    });
    expect(visible(none)).toContain('Active at the origin — Active here 12 Gap —');
  });

  it('alerts about stray rows, and only about them', () => {
    expect(health(dollarOverview, { default_partition_rows: 3 })).toMatch(/role="alert"><p>Rows in the default partition: 3\./);
    expect(health(dollarOverview, { default_partition_rows: 0 })).not.toContain('role="alert"');
    expect(health(dollarOverview, { default_partition_rows: null })).toContain('The worker has not reported yet');
    expect(health(dollarOverview, { default_partition_rows: null })).not.toContain('role="alert"');
  });

  it('names the snapshot age against its limit', () => {
    expect(health(dollarOverview, { registry_snapshot_age_s: 900 })).toContain('15 min, fresh');
    expect(health(dollarOverview, { registry_snapshot_age_s: 901 })).toContain('15 min, stale');
  });

  it('dates the end of platform data in the time zone of the program', () => {
    expect(partOf(render(dollarOverview), 'Data Health')).toContain('2026-11-01 01:00 PDT');
    expect(partOf(render(euroOverview), 'Data Health')).toContain('No linkedin_api data is in use');
  });
});

describe('audiences', () => {
  const tier = (label: string, sample_n: number) => ({ row_key: label, label, sample_n, metrics: {}, provenance: [] });
  const tiers = applySuppression(
    { dimension: 'warmth_tier', metric_keys: [], rows: [tier('warm', 30), tier('cool_dormant', 12), tier('cold', 4)], total: tier('Total', 46) }, 10,
  );

  it('counts contacts per warmth tier under the slugs of the contract', () => {
    const html = partOf(render({ ...dollarOverview, contacts: { trackingEnabled: true, tiers } }), 'Contacts');
    expect(visible(rowOf(html, 'warm'))).toContain('warm 30');
    expect(rowOf(html, 'cold')).toContain('Insufficient sample (n &lt; 10)');
    expect(rowOf(html, 'cool_dormant')).toContain('it would reveal a smaller group');
    expect(visible(rowOf(html, 'Total'))).toContain('46');
    expect(html).not.toContain('warmth cannot be observed');
  });

  it('explains unobservable warmth, and shows partners as a number only', () => {
    const html = render({ ...euroOverview, contacts: { trackingEnabled: false, tiers }, partners: 3 });
    expect(partOf(html, 'Contacts')).toContain('warmth cannot be observed');
    expect(visible(partOf(html, 'Partners'))).toBe(' Partners Partners of the organization 3 ');
  });
});
