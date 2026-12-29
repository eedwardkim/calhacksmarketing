import { handleAuthRequest } from '@waggle/auth';
import { getDb } from '@/lib/db';
import { getWebEnv } from '@/lib/env';
import { toErrorResponse } from '@/lib/errors';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Dashboard sessions only. Click refs and tracking cookies belong to the tenant origin (V3 §3.3), never here. */
async function handler(request: Request): Promise<Response> {
  try {
    return await handleAuthRequest({ db: getDb(), env: getWebEnv() }, request);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export { handler as GET, handler as POST };
