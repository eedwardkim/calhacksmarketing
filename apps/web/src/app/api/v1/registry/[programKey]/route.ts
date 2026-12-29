import { createRegistrySnapshotPort } from '@waggle/ingest';
import { getDb } from '../../../../../lib/db';
import { getWebEnv } from '../../../../../lib/env';
import { createRegistryHandler } from './handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Public as GET /v1/registry/[programKey] through the rewrite in next.config.ts. */
export const GET = createRegistryHandler(() => {
  const db = getDb();
  return { db, registry: createRegistrySnapshotPort({ db, env: getWebEnv() }) };
});
