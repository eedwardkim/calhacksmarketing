import { defineConfig } from '@playwright/test';

/**
 * Browser and accessibility tests against the real app, its own scratch database and a simulated origin
 * (e2e/support/global-setup.ts). They serve the production build if there is one, so build first:
 *   pnpm build && pnpm --filter @waggle/web exec playwright test
 * E2E_CHROMIUM_PATH names an installed Chrome for machines without the bundled browser.
 */
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/support/global-setup.ts',
  // One database and one server for all files, and the export quota counts per person.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${process.env.WEB_PORT ?? 3000}`,
    viewport: { width: 1280, height: 720 },
    reducedMotion: 'reduce',
    // A trace or a video would keep contact data and session cookies on disk.
    trace: 'off',
    video: 'off',
    screenshot: 'off',
    launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
