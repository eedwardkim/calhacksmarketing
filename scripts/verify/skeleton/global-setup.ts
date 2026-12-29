import type { TestProject } from 'vitest/node';
import { migrate } from '../../../packages/db/src/migrator';
import { createScratchDatabase } from '../../../packages/db/src/testing/scratch';
import { seedTenantFixture, tenants } from './lib/fixtures';
import { startWeb } from './lib/web-server';

export interface SkeletonContext {
  webUrl: string;
  webPid: number;
  databaseName: string;
  migratorUrl: string;
  appWebUrl: string;
  appWorkerUrl: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    skeleton: SkeletonContext;
  }
}

/** One migrated scratch database with the three baseline tenants, and one real web server on top of it. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const database = await createScratchDatabase();
  try {
    await migrate({ connectionString: database.migratorUrl });
    for (const tenant of Object.values(tenants)) await seedTenantFixture(database.migratorUrl, tenant);
    const web = await startWeb({
      DATABASE_URL: database.appWebUrl,
      B0_SKELETON_ORG_IDS: Object.values(tenants).map((tenant) => tenant.org_id).join(','),
    });
    project.provide('skeleton', {
      webUrl: web.url, webPid: web.pid, databaseName: database.name,
      migratorUrl: database.migratorUrl, appWebUrl: database.appWebUrl, appWorkerUrl: database.appWorkerUrl,
    });
    return async () => {
      if (web.errors()) process.stderr.write(`\nThe web server logged errors:\n${web.errors()}\n`);
      await web.stop();
      await database.drop();
    };
  } catch (error) {
    await database.drop();
    throw error;
  }
}
