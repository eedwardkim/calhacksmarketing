import { orgRoute } from '../../roles/_lib/org-request';
import { apiKeyRouteDeps, deleteApiKey } from '../handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Revokes the key. The row stays, because audit entries refer to it. */
export const DELETE = orgRoute(apiKeyRouteDeps, deleteApiKey);
