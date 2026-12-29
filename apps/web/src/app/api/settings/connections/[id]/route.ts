import { orgRoute } from '../../roles/_lib/org-request';
import { connectionRouteDeps, deleteConnection, getConnection, patchConnection } from '../handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = orgRoute(connectionRouteDeps, getConnection);
export const PATCH = orgRoute(connectionRouteDeps, patchConnection);
export const DELETE = orgRoute(connectionRouteDeps, deleteConnection);
