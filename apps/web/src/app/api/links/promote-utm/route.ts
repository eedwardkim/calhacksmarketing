import { createLinkHandlers } from '../handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const { POST } = createLinkHandlers().promoteUtm;
