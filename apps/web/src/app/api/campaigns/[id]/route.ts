import { createCampaignHandlers } from '../handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const { GET, PATCH, DELETE } = createCampaignHandlers().item;
