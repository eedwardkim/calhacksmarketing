import { orgRoute } from '../roles/_lib/org-request';
import { connectionRouteDeps, getConnections, postConnection } from './handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = orgRoute(connectionRouteDeps, getConnections);
export const POST = orgRoute(connectionRouteDeps, postConnection);
