import { orgRoute, orgRouteDeps } from '../settings/roles/_lib/org-request';
import { getAudit } from './handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = orgRoute(orgRouteDeps, getAudit);
