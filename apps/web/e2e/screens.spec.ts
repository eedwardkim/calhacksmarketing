import { OTHER_PROGRAM, PROGRAM } from './support/ids';
import { expect, test } from './support/test';

test('shows both touches side by side on the Overview', async ({ page, signIn }) => {
  await signIn('owner');
  await page.goto(`/programs/${PROGRAM}/overview`);
  for (const title of ['Now', 'Pace & Funnel', 'Attribution', 'Data Health']) await expect(page.getByRole('region', { name: title, exact: true })).toBeVisible();
  const credit = page.getByRole('region', { name: 'Credit by source, first touch and last touch' });
  await expect(credit.getByRole('columnheader')).toHaveText(['Source', 'First touch', 'Last touch', 'Notes']);
  await expect(page.getByRole('region', { name: 'Contacts', exact: true })).toHaveCount(0);
});

test('says plainly what Learnings cannot show yet', async ({ page, signIn }) => {
  await signIn('otherOwner');
  await page.goto(`/programs/${OTHER_PROGRAM}/learnings`);
  await expect(page.getByText('No cohort retention or referral rows have been computed for this program yet.')).toBeVisible();
  await page.getByRole('link', { name: 'Creative Tags' }).click();
  await expect(page.getByText(/locked in mode M0/)).toBeVisible();
  await page.getByRole('link', { name: 'Cycle Seal' }).click();
  await expect(page.getByText('This cycle has not been sealed yet.')).toBeVisible();
  await expect(page.getByText('Not available until this cycle is sealed.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Export sealed CSV' })).toHaveAttribute('aria-disabled', 'true');
});

test('opens all eight Settings tabs', async ({ page, signIn }) => {
  await signIn('owner');
  await page.goto(`/settings?program_id=${PROGRAM}`);
  const tabs = page.getByRole('navigation', { name: 'Settings' }).getByRole('link');
  await expect(tabs).toHaveText([
    'Organization & Programs', 'Stages', 'Tags', 'Cost Presets', 'Connectors & Capabilities', 'Roles & Access', 'Privacy, Retention & Audit', 'Display & Presets',
  ]);
  await expect(page.getByText('Organization profile editing is managed outside the app.')).toBeVisible();
  for (const [tab, text] of [
    ['Stages', 'Submitted'], ['Tags', 'Angle'], ['Cost Presets', 'Campus flyers'], ['Connectors & Capabilities', 'API keys'], ['Roles & Access', 'reviewer'],
    ['Privacy, Retention & Audit', 'Audit log'], ['Display & Presets', 'Display density applies to this browser only; server-synced presets are not available yet.'],
  ] as const) {
    await tabs.filter({ hasText: tab }).click();
    await expect(tabs.filter({ hasText: tab })).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('main')).toContainText(text);
  }
});

test('switches between comfortable and compact rows in this browser', async ({ page, signIn }) => {
  await signIn('owner');
  const heights = async () => {
    await page.goto(`/programs/${PROGRAM}/links`);
    // A row without notes has exactly the height of the density.
    return page.locator('tr[data-row-kind="source_bucket"]', { hasText: 'Email blasts' }).evaluate((row) => Math.round(row.getBoundingClientRect().height));
  };
  expect(await heights()).toBe(42);
  await page.goto('/settings?tab=display');
  await page.getByRole('radio', { name: /Compact/ }).check();
  await expect(page.locator('.wg-root[data-density="compact"]')).toBeVisible();
  expect(await heights()).toBe(34);
});

test('gives the focus back when a dialog closes', async ({ page, signIn }) => {
  await signIn('owner');
  await page.goto(`/programs/${PROGRAM}/links`);
  const opener = page.getByRole('button', { name: 'New link' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'New link' });
  await expect(dialog.getByRole('heading', { name: 'New link' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});
