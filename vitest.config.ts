import { defineConfig } from 'vitest/config';

// Three independent projects so CI and lanes can run them separately or in parallel.
//  - unit:     pure, no database, no network
//  - db:       PostgreSQL 16 integration; every file works on its own scratch database
//  - skeleton: WS-1, 3, 4, 7, 8 against a migrated database and the running web app
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          include: ['packages/**/src/**/*.test.ts', 'apps/**/src/**/*.test.ts'],
          exclude: ['**/node_modules/**', '**/*.db.test.ts'],
        },
      },
      {
        test: {
          name: 'db',
          environment: 'node',
          include: ['packages/**/src/**/*.db.test.ts', 'apps/**/src/**/*.db.test.ts'],
          exclude: ['**/node_modules/**'],
          globalSetup: ['packages/db/src/testing/global-setup.ts'],
          testTimeout: 20_000,
          hookTimeout: 40_000,
        },
      },
      {
        test: {
          name: 'skeleton',
          environment: 'node',
          include: ['scripts/verify/skeleton/**/*.test.ts'],
          globalSetup: ['scripts/verify/skeleton/global-setup.ts'],
          testTimeout: 30_000,
          hookTimeout: 90_000,
        },
      },
    ],
  },
});
