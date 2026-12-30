import { expect, type Page, test as base } from '@playwright/test';
import { SESSIONS_VARIABLE, type Sessions } from './session-names';

export { expect };

const sessions = (): Sessions => JSON.parse(process.env[SESSIONS_VARIABLE] ?? '{}') as Sessions;

export const test = base.extend<{ signIn: (who: keyof Sessions) => Promise<void> }>({
  signIn: async ({ context, baseURL }, provide) => {
    await provide(async (who) => {
      const [name = '', value = ''] = sessions()[who].split(/=(.*)/s);
      await context.addCookies([{ name, value, url: baseURL }]);
    });
  },
});

/** Everything the page has kept in this browser, as one text. */
export const storedText = (page: Page): Promise<string> =>
  page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie, location.href]));
