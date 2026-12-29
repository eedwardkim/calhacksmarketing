import type { TestProject } from 'vitest/node';
import { migrate } from '../migrator';
import { createScratchDatabase } from './scratch';

declare module 'vitest' {
  export interface ProvidedContext {
    templateDatabase: string;
  }
}

/** Migrates one template database per run; test files clone it instead of migrating again. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const template = await createScratchDatabase();
  try {
    await migrate({ connectionString: template.migratorUrl });
  } catch (error) {
    await template.drop();
    throw error;
  }
  project.provide('templateDatabase', template.name);
  return () => template.drop();
}
