import { readFile } from 'node:fs/promises';
import { PROGRAM } from './support/ids';
import { expect, storedText, test } from './support/test';

const INCOMPLETE = `/programs/${PROGRAM}/incomplete`;
const PEOPLE = 'tr[data-row-kind="person"]';

test('shows an owner totals only, and why', async ({ page, signIn }) => {
  await signIn('owner');
  const requests: string[] = [];
  page.on('request', (request) => requests.push(new URL(request.url()).pathname));
  await page.goto(INCOMPLETE);
  await expect(page.getByText('Contact data needs the outreach role, which no other role includes, not even owner or admin.')).toBeVisible();
  const strip = page.getByRole('region', { name: 'Account reconciliation' });
  await expect(strip.getByRole('listitem')).toHaveCount(8);
  const shares = (await strip.getByRole('listitem').allTextContents()).map((text) => Number(/([\d.]+)%/.exec(text)?.[1]));
  expect(shares.reduce((sum, share) => sum + share, 0)).toBeCloseTo(100, 5);
  await expect(page.locator(PEOPLE)).toHaveCount(0);
  expect(requests).not.toContain('/api/incomplete');
});

test('lists people with their source and never receives or stores their key', async ({ page, signIn }) => {
  await signIn('outreach');
  const answer = page.waitForResponse('**/api/incomplete?*');
  await page.goto(INCOMPLETE);
  const response = await answer;
  expect(response.headers()).toMatchObject({ 'cache-control': 'no-store', pragma: 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
  expect(await response.text()).not.toMatch(/external_subject_id|identity_namespace|v1_[0-9a-f]{64}/);

  await expect(page.locator(PEOPLE)).toHaveCount(50);
  await expect(page.getByText('Filtered across 50 loaded records (scan cap: 1,000)')).toBeVisible();
  const known = page.locator(PEOPLE, { hasText: 'person-1@example.invalid' });
  await expect(known).toContainText('Campus flyers');
  await expect(known).toContainText('7K3QXMT');
  await expect(page.locator(PEOPLE, { hasText: 'person-50@example.invalid' })).toContainText('Unattributed');
  await expect(page.locator(PEOPLE, { hasText: 'person-50@example.invalid' })).toContainText('50h');

  expect(await storedText(page)).not.toContain('@example.invalid');
});

test('selects one page only and forgets the selection with every filter', async ({ page, signIn }) => {
  await signIn('outreach');
  await page.goto(INCOMPLETE);
  const all = page.getByRole('checkbox', { name: 'Select all people on this page' });
  await all.check();
  await expect(page.getByText('50 selected on this page')).toBeVisible();
  await page.getByRole('checkbox', { name: 'Select person-1@example.invalid' }).uncheck();
  await expect(page.getByText('49 selected on this page')).toBeVisible();
  expect(await all.evaluate((box: HTMLInputElement) => box.indeterminate)).toBe(true);

  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page.getByText('Page 2')).toBeVisible();
  await expect(page.locator(PEOPLE).first()).toBeVisible();
  await expect(page.getByText(/selected on this page/)).toHaveCount(0);

  await page.locator(PEOPLE).first().getByRole('checkbox').check();
  await page.getByLabel('Idle for').selectOption('72');
  await expect(page.getByText('Page 1')).toBeVisible();
  await expect(page.locator(PEOPLE).first()).toContainText('3d');
  await expect(page.getByText(/selected on this page/)).toHaveCount(0);
});

test('filters by source without telling the origin', async ({ page, signIn }) => {
  await signIn('outreach');
  await page.goto(INCOMPLETE);
  await page.getByLabel('Source', { exact: true }).selectOption({ label: 'Campus flyers' });
  await expect(page.locator(PEOPLE)).toHaveCount(2);
  await page.getByLabel('Source', { exact: true }).selectOption({ label: 'Unattributed' });
  await expect(page.locator(PEOPLE)).toHaveCount(50);
  await expect(page.locator(PEOPLE, { hasText: 'person-1@example.invalid' })).toHaveCount(0);
});

test('exports with a reason, and leads to a new sign-in when the last one is too old', async ({ page, signIn }) => {
  await signIn('outreachStale');
  await page.goto(INCOMPLETE);
  await page.getByRole('button', { name: 'Export CSV' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export CSV' });
  await dialog.getByLabel('Reason').fill('too short');
  await dialog.getByRole('button', { name: 'Download CSV' }).click();
  expect(await dialog.getByLabel('Reason').evaluate((field: HTMLTextAreaElement) => field.validity.tooShort)).toBe(true);
  await dialog.getByLabel('Reason').fill('Weekly outreach call');
  await dialog.getByRole('button', { name: 'Download CSV' }).click();
  await expect(dialog.getByRole('button', { name: 'Sign in again' })).toBeVisible();

  await signIn('outreach');
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Download CSV' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^incomplete-[a-z0-9-]+\.csv$/);
  const lines = (await readFile(await download.path(), 'utf8')).trimEnd().split('\r\n');
  await download.delete();
  expect(lines[0]).toMatch(/^# exported_by=\S+ exported_at=\S+ program=\S+ filter=.* row_count=120 reason=Weekly outreach call$/);
  expect(lines).toHaveLength(122);
  await expect(dialog).toContainText('The file was downloaded.');
});

test('previews reminders before it sends them', async ({ page, signIn }) => {
  await signIn('outreach');
  await page.goto(INCOMPLETE);
  await page.getByLabel('Source', { exact: true }).selectOption({ label: 'Campus flyers' });
  const opener = page.getByRole('button', { name: 'Send reminders' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Send reminders' });
  await expect(dialog).toContainText('Reminders cannot follow the source filter.');
  await dialog.getByLabel('Template key').fill('finish_form');
  await dialog.getByLabel('Campaign key').fill('week-3');
  await dialog.getByLabel('This is about a final deadline').check();
  await expect(dialog.getByLabel('Holdout (%)')).toBeDisabled();
  await dialog.getByRole('button', { name: 'Preview recipients' }).click();
  await expect(dialog).toContainText('Preview. Nothing has been sent.');
  const send = dialog.getByRole('button', { name: /^Send to \d+ people$/ });
  await expect(send).toBeVisible();

  // A change makes the preview worthless.
  await dialog.getByLabel('Maximum recipients').fill('5');
  await expect(send).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Preview recipients' }).click();
  await dialog.getByRole('button', { name: 'Send to 5 people' }).click();
  await expect(dialog).toContainText(/The origin (has sent|has accepted) the reminders/);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(opener).toBeFocused();
});
