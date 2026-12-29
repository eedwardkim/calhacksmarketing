import { assertRuntimeRole } from '@waggle/db';
import { getDb } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Ready only with a valid environment and a database connection under the unprivileged app_web role. */
export async function GET(): Promise<Response> {
  let ready = true;
  try {
    await assertRuntimeRole(getDb(), 'app_web');
  } catch (error) {
    ready = false;
    console.error(`[health] not ready: ${error instanceof Error ? error.name : 'unknown error'}`);
  }
  return Response.json({ status: ready ? 'ok' : 'unavailable' }, { status: ready ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
}
