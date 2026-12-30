import { getDb } from '../../../../lib/db';
import { getWebEnv } from '../../../../lib/env';
import { createEdgeIngestHandler } from './handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = createEdgeIngestHandler(() => ({ db: getDb(), env: getWebEnv() }));
