import { expect, storedText, test } from './support/test';
import { OTHER_ORG, OTHER_PROGRAM, PROGRAM, SIBLING_PROGRAM } from './support/ids';

const LINKS = `/programs/${PROGRAM}/links`;

test('asks for a sign-in in place, without any data', async ({ page }) => {
  const response = await page.goto(LINKS);
  expect(response?.status()).toBe(200);
  expect(new URL(page.url()).pathname).toBe(LINKS);
  await expect(page.getByRole('heading', { name: 'Sign in to continue' })).toBeVisible();
  await expect(page.locator('[data-row-kind]')).toHaveCount(0);
});

test('keeps mixed clicks apart and divides the total by costed buckets only', async ({ page, signIn }) => {
  await signIn('owner');
  await page.goto(LINKS);
  await expect(page.locator('[data-top-bar="clicks"]')).toHaveText('100 edge · 40 origin');

  const bucket = page.locator('tr[data-row-kind="source_bucket"]', { hasText: 'Campus flyers' });
  await expect(bucket.locator('[data-column="clicks"]')).toHaveText('100 edge · 40 origin');
  await expect(bucket.locator('[data-column="cost_per_goal"]')).toContainText('$12.00');
  await expect(bucket.locator('[data-column="cost_per_goal"]')).toContainText('All measured goals');

  const total = page.locator('tfoot tr[data-row-kind="total"]');
  await expect(total.locator('[data-column="clicks"]')).toHaveText('100 edge · 40 origin');
  await expect(total.locator('[data-column="goal"]')).toHaveText('62');
  // 240 dollars / 20 goals of the one costed bucket. All 62 goals would give $3.87.
  await expect(total.locator('[data-column="cost_per_goal"]')).toContainText('$12.00(1 of 6 buckets costed)');

  const uncosted = page.locator('tr[data-row-kind="source_bucket"]', { hasText: 'Email blasts' }).locator('[data-column="cost_per_goal"]');
  await expect(uncosted).toContainText('—');
  await expect(uncosted).not.toContainText('$');
});

test('opens a mixed bucket into its click origins and its links', async ({ page, signIn }) => {
  await signIn('owner');
  await page.goto(LINKS);
  const segments = page.locator('tr[data-row-kind="origin_segment"]');
  await expect(segments.first()).toBeHidden();
  const toggle = page.getByRole('button', { name: 'Details of Campus flyers' });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(segments.locator('visible=true').first()).toContainText('Edge redirect');
  await expect(page.locator('tr[data-row-kind="placement_ref"]')).toBeVisible();
});

test('inspects a link with its QR code, and has none for Unattributed', async ({ page, signIn }) => {
  await signIn('owner');
  await page.goto(LINKS);
  await page.locator('tr[data-row-kind="source_bucket"]').getByRole('button', { name: 'Campus flyers', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Campus flyers' });
  await expect(drawer.getByRole('link')).toHaveText(['Download PNG — Digital (1024px)', 'Download PNG — Print (2048px, ECC Q)', 'Download SVG (Vector, ECC Q)']);
  const code = drawer.getByRole('img', { name: /QR code/ });
  await expect.poll(() => code.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  const island = await drawer.locator('.wg-qr').evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(island).toBe('rgb(255, 255, 255)');
  await expect(drawer).toContainText(/CPC—/);
  await expect(drawer).toContainText('Manual note (unverified)');
  await expect(drawer).toContainText('Last conversion sync');

  const [download] = await Promise.all([page.waitForEvent('download'), drawer.getByRole('link', { name: /1024px/ }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.png$/);

  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  const residual = page.locator('tr[data-row-kind="unattributed"]');
  await expect(residual).toContainText('Unattributed');
  await expect(residual.locator('a, button, img')).toHaveCount(0);
});

test('switches goal view, cost basis and group through the address', async ({ page, signIn }) => {
  await signIn('owner');
  await page.goto(LINKS);
  await page.getByLabel('Attribution view').selectOption('first');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page).toHaveURL(/view=first/);
  await page.getByRole('link', { name: 'Social', exact: true }).click();
  await expect(page).toHaveURL(/group=Social/);
  await expect(page).toHaveURL(/view=first/);
  await expect(page.locator('tbody tr[data-row-kind="source_bucket"]')).toHaveCount(2);
  await expect(page.locator('tfoot tr[data-row-kind="total"]')).toBeVisible();
});

test('promotes a hand-tagged link, says when the edge does not have it yet, and retires it', async ({ page, signIn }) => {
  await signIn('owner');
  // The edge belongs to another service, so its answer is simulated here. Everything else is real.
  let published = 0;
  await page.route('**/api/links/*/publish*', (route) => {
    published += 1;
    if (published === 1) return route.fulfill({ status: 502, json: { error: { code: 'edge_unavailable', message: 'The edge did not answer. Try again.', request_id: 'synthetic' } } });
    return route.fulfill({ status: 200, json: {} });
  });
  await page.goto(LINKS);
  await page.getByRole('button', { name: /Promote to placement/ }).click();
  const form = page.getByRole('dialog', { name: 'Promote to placement' });
  await expect(form.getByLabel('utm_source')).toHaveValue('flyer');
  await form.getByLabel('Label').fill('Printed flyer');
  await form.getByLabel('Source bucket').selectOption({ label: 'Email blasts' });
  await form.getByRole('button', { name: 'Promote' }).click();
  await expect(form).toContainText('The link is saved, but the edge does not serve it yet.');
  await expect(form.getByRole('alert')).toContainText('The edge did not answer');
  await form.getByRole('button', { name: 'Publish again' }).click();
  await expect(form).toBeHidden();

  await page.getByRole('button', { name: 'Details of Email blasts' }).click();
  const row = page.locator('tr[data-row-kind="placement_ref"]', { hasText: 'Printed flyer' });
  await row.getByRole('button', { name: 'Printed flyer' }).click();
  const drawer = page.getByRole('dialog', { name: 'Printed flyer', exact: true });
  await drawer.getByRole('button', { name: 'Retire link' }).click();
  await page.getByRole('dialog', { name: 'Retire Printed flyer?' }).getByRole('button', { name: 'Retire link' }).click();
  await expect(drawer).toContainText('Retired. The link no longer leads to its destination.');
  expect(published).toBe(3);
  await expect(row).toContainText('Retired');
  await expect(drawer.locator('.wg-qr')).toHaveCount(0);
});

test('offers a first attribution run where there is none, and further ones after it', async ({ page, signIn }) => {
  await signIn('owner');
  await page.goto(`/programs/${SIBLING_PROGRAM}/links`);
  await expect(page.getByText('No attribution run yet. Conversion')).toBeVisible();
  await page.getByRole('button', { name: 'Run attribution' }).click();
  await expect(page.getByText('No attribution run yet. Conversion')).toBeHidden();
  await expect(page.getByText('columns come from the attribution run of')).toBeVisible();

  const again = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/attribution-runs'));
  await page.getByRole('button', { name: 'Run attribution' }).click();
  expect((await again).status()).toBe(201);
});

test('has no Incomplete view for a tenant without progress tracking', async ({ page, signIn }) => {
  await signIn('otherOwner');
  await page.goto(`/programs/${OTHER_PROGRAM}/incomplete`);
  await expect(page).toHaveURL(new RegExp(`/programs/${OTHER_PROGRAM}/links$`));
  await expect(page.getByRole('navigation').first()).not.toContainText('Incomplete');
  await expect(page.locator('[data-top-bar="clicks"]')).toHaveText('No click tracking');
});

test('lets somebody with two organizations choose, and keeps the choice in every link', async ({ page, signIn }) => {
  await signIn('both');
  await page.goto(`/programs/${OTHER_PROGRAM}/links`);
  await page.getByRole('link', { name: 'summit' }).click();
  await expect(page).toHaveURL(new RegExp(`org_id=${OTHER_ORG}`));
  await page.getByRole('link', { name: 'Overview' }).click();
  await expect(page).toHaveURL(new RegExp(`/overview\\?.*org_id=${OTHER_ORG}`));
  // An analyst reads. Nothing on the page offers a change.
  await page.getByRole('link', { name: 'Links', exact: true }).click();
  await expect(page.getByRole('button', { name: 'New link' })).toHaveCount(0);
  expect(await storedText(page)).not.toContain('@');
});
