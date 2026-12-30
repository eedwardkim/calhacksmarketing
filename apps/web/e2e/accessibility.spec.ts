import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { OTHER_PROGRAM, PROGRAM, SIBLING_PROGRAM } from './support/ids';
import type { Sessions } from './support/session-names';
import { expect, test } from './support/test';

interface State {
  name: string;
  who: keyof Sessions | null;
  path: string;
  /** Brings the page into the state to check. */
  open?: (page: Page) => Promise<unknown>;
}

const program = (section: string, id = PROGRAM) => `/programs/${id}/${section}`;
const people = (page: Page) => page.locator('tr[data-row-kind="person"]').first().waitFor();
const press = (name: string) => async (page: Page) => {
  await page.getByRole('button', { name }).first().click();
  await page.getByRole('dialog').waitFor();
};
const settings = ['organization', 'stages', 'tags', 'costs', 'connectors', 'roles', 'privacy', 'display'];

const STATES: State[] = [
  { name: 'sign-in', who: null, path: program('links') },
  { name: 'choice of organization', who: 'both', path: '/settings' },
  { name: 'Links', who: 'owner', path: program('links') },
  { name: 'Links, bucket opened', who: 'owner', path: program('links'), open: (page) => page.getByRole('button', { name: 'Details of Campus flyers' }).click() },
  { name: 'link inspector', who: 'owner', path: program('links'), open: async (page) => {
    await page.locator('tr[data-row-kind="source_bucket"]').getByRole('button', { name: 'Campus flyers', exact: true }).click();
    await page.locator('.wg-qr').waitFor();
  } },
  { name: 'new link', who: 'owner', path: program('links'), open: press('New link') },
  { name: 'Links of another tenant', who: 'otherOwner', path: program('links', OTHER_PROGRAM) },
  { name: 'Incomplete, totals only', who: 'owner', path: program('incomplete') },
  { name: 'Incomplete', who: 'outreach', path: program('incomplete'), open: people },
  { name: 'export', who: 'outreach', path: program('incomplete'), open: press('Export CSV') },
  { name: 'reminders', who: 'outreach', path: program('incomplete'), open: press('Send reminders') },
  { name: 'Overview', who: 'owner', path: program('overview') },
  ...['retention', 'creative', 'seal'].map((tab) => ({ name: `Learnings, ${tab}`, who: 'owner' as const, path: `${program('learnings')}?tab=${tab}` })),
  { name: 'sealed cycle', who: 'owner', path: `${program('learnings', SIBLING_PROGRAM)}?tab=seal` },
  { name: 'sealed cycle, export', who: 'owner', path: `${program('learnings', SIBLING_PROGRAM)}?tab=seal`, open: press('Export sealed CSV') },
  ...settings.map((tab) => ({ name: `Settings, ${tab}`, who: 'owner' as const, path: `/settings?tab=${tab}`, open: (page: Page) => page.waitForLoadState('networkidle') })),
];

const VIEWPORTS = [[1440, 900], [1280, 720], [390, 844], [320, 640]] as const;

for (const [width, height] of VIEWPORTS) {
  test.describe(`at ${width}×${height}`, () => {
    test.use({ viewport: { width, height } });
    for (const { name, who, path, open } of STATES) {
      test(name, async ({ page, signIn }) => {
        if (who) await signIn(who);
        await page.goto(path);
        await open?.(page);

        const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze();
        expect(violations.filter(({ impact }) => impact === 'critical' || impact === 'serious').map(describeViolation)).toEqual([]);
        expect(await page.evaluate(measure)).toEqual({ overflow: 0, shadows: [], smallTargets: [] });
      });
    }
  });
}

const describeViolation = ({ id, nodes }: { id: string; nodes: { target: unknown; failureSummary?: string }[] }) => `${id}: ${nodes.map(({ target, failureSummary }) => `${String(target)} (${failureSummary})`).join(' | ')}`;

/** Runs in the page: reflow (SC 1.4.10), flat surfaces, and the size of every pointer target (SC 2.5.8). */
function measure() {
  const root = document.documentElement;
  const name = (element: Element) => `${element.tagName.toLowerCase()}.${element.className} "${(element.textContent ?? '').trim().slice(0, 30)}"`;
  const isVisible = (element: Element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const visible = [...document.body.querySelectorAll('*')].filter(isVisible);
  const targets = visible.filter((element) => element.matches('a[href], button, input:not([type=hidden]), select, textarea, [role=button]') && !element.closest('.app-skip'));
  return {
    overflow: Math.max(0, root.scrollWidth - root.clientWidth),
    shadows: visible.filter((element) => getComputedStyle(element).boxShadow !== 'none').map(name),
    smallTargets: targets
      .filter((element) => {
        // A label belongs to the target of its box. A link inside a sentence is exempt.
        const { width, height } = (element.closest('label') ?? element).getBoundingClientRect();
        return (width < 24 || height < 24) && !(element.matches('a') && element.closest('p'));
      })
      .map(name),
  };
}

const styleOf = (page: Page, selector: string, ...names: string[]) =>
  page.locator(selector).first().evaluate((element, wanted) => wanted.map((name) => getComputedStyle(element).getPropertyValue(name)), names);

test.describe('locked colours and keyboard', () => {
  test.beforeEach(async ({ page, signIn }) => {
    await signIn('owner');
    await page.goto(program('links'));
  });

  test('draws a light focus ring on dark controls and a dark one on light surfaces', async ({ page }) => {
    const focusBy = async (selector: string) => {
      await page.locator(selector).first().focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      return styleOf(page, ':focus-visible', 'outline-color', 'outline-width', 'outline-style');
    };
    expect(await focusBy('.links-filters .wg-button')).toEqual(['rgb(138, 180, 248)', '2px', 'solid']);
    expect(await styleOf(page, ':focus-visible', 'outline-offset', 'border-top-color')).toEqual(['2px', 'rgb(110, 110, 110)']);
    expect(await focusBy('.wg-button[data-variant="primary"]')).toEqual(['rgb(14, 14, 14)', '2px', 'solid']);
    await page.locator('tr[data-row-kind="source_bucket"]').getByRole('button', { name: 'Campus flyers', exact: true }).click();
    expect(await focusBy('.wg-qr a')).toEqual(['rgb(14, 14, 14)', '2px', 'solid']);
    expect(await styleOf(page, '.wg-qr', 'background-color', 'forced-color-adjust')).toEqual(['rgb(255, 255, 255)', 'none']);
  });

  test('marks the steepest drop with its own border and tint', async ({ page }) => {
    await page.goto(program('overview'));
    expect(await styleOf(page, '[data-steepest]', 'background-color', 'border-top-color')).toEqual(['rgb(42, 30, 19)', 'rgb(150, 103, 52)']);
  });

  test('shows a tooltip on focus and hides it with Escape, before anything else closes', async ({ page }) => {
    await page.locator('tr[data-row-kind="source_bucket"]').getByRole('button', { name: 'Campus flyers', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'Campus flyers' });
    await expect(drawer).toBeVisible();
    await page.getByRole('columnheader', { name: /Conv\. %/ }).locator('button, [tabindex="0"]').first().focus();
    const tooltip = page.getByRole('tooltip').filter({ hasText: 'Goals divided by starts' });
    await expect(tooltip).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tooltip).toBeHidden();
    await expect(drawer).toBeVisible();
  });

  test('never hides the focused control below a sticky header or footer', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 420 });
    const region = page.getByRole('region', { name: 'Links by source bucket' });
    await region.focus();
    const count = await region.locator('button:visible').count();
    expect(count).toBeGreaterThan(6);
    for (let i = 0; i < count; i += 1) {
      await page.keyboard.press('Tab');
      const covered = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement;
        const { left, top, width, height } = element.getBoundingClientRect();
        const hit = document.elementFromPoint(left + width / 2, top + height / 2);
        return hit !== null && (element.contains(hit) || hit.contains(element)) ? null : element.textContent;
      });
      expect(covered).toBeNull();
    }
  });
});
