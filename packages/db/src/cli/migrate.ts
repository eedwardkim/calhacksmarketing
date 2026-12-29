import { migrate } from '../migrator';

const connectionString = process.env.MIGRATOR_DATABASE_URL;
if (!connectionString) {
  console.error('db:migrate: MIGRATOR_DATABASE_URL is not set');
  process.exit(1);
}

try {
  const result = await migrate({ connectionString, log: (message) => console.log(`db:migrate: ${message}`) });
  console.log(`db:migrate: ${result.applied.length} applied, ${result.skipped.length} already up to date`);
} catch (error) {
  console.error(`db:migrate: ${error instanceof Error ? error.message : 'failed'}`);
  process.exit(1);
}
