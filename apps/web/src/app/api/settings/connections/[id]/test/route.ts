import { orgRoute } from '../../../roles/_lib/org-request';
import { connectionRouteDeps, postConnectionTest } from '../../handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = orgRoute(connectionRouteDeps, postConnectionTest);
