import { orgRoute, orgRouteDeps } from './_lib/org-request';
import { getRoles, postRole } from './handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = orgRoute(orgRouteDeps, getRoles);
export const POST = orgRoute(orgRouteDeps, postRole);
