import { orgRoute, orgRouteDeps } from '../_lib/org-request';
import { deleteRole } from '../handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const DELETE = orgRoute(orgRouteDeps, deleteRole);
