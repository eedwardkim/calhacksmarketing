import { createProgramHandlers } from './handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const { GET, POST } = createProgramHandlers().collection;
