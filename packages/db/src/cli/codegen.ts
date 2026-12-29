import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { generateDatabaseTypes } from '../codegen';

const connectionString = process.env.MIGRATOR_DATABASE_URL;
if (!connectionString) {
  console.error('codegen: MIGRATOR_DATABASE_URL is not set');
  process.exit(1);
}
const client = new pg.Client({ connectionString });
await client.connect();
try {
  await writeFile(fileURLToPath(new URL('../database.ts', import.meta.url)), await generateDatabaseTypes(client));
  console.log('codegen: wrote packages/db/src/database.ts');
} finally {
  await client.end();
}
