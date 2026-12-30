import { orgRoute } from '../roles/_lib/org-request';
import { apiKeyRouteDeps, getApiKeys, postApiKey } from './handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = orgRoute(apiKeyRouteDeps, getApiKeys);
export const POST = orgRoute(apiKeyRouteDeps, postApiKey);
