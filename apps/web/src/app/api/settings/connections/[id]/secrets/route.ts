import { orgRoute } from '../../../roles/_lib/org-request';
import { connectionRouteDeps, putSecret } from '../../handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const PUT = orgRoute(connectionRouteDeps, putSecret);
