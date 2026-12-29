import { getDb } from '../../../../../lib/db';
import { getWebEnv } from '../../../../../lib/env';
import { createSendgridWebhookHandler } from './handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = createSendgridWebhookHandler(() => ({ db: getDb(), env: getWebEnv() }));
