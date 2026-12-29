import { getDb } from '../../../../../lib/db';
import { getWebEnv } from '../../../../../lib/env';
import { createIngestEventsHandler } from './handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Public as POST /v1/ingest/events through the rewrite in next.config.ts. */
export const POST = createIngestEventsHandler(() => ({ db: getDb(), env: getWebEnv() }));
