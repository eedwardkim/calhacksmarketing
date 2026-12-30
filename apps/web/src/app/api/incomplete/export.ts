import { INCOMPLETE_EXPORT_ORG_DAILY_MAX, INCOMPLETE_EXPORT_USER_DAILY_MAX } from '@waggle/contracts/constants';
import type { RateLimitPort } from '@waggle/contracts/ports';
import { ApiError } from '../../../lib/errors';
import type { Actor } from '../programs/_shared/access';
import { CSV_CONTENT_TYPE, csvFilename, type CsvWatermark, toCsv } from './csv';

// What every CSV export route has in common besides the serializer (V3 §4.3).

const DAY_S = 86_400;

/** No cache keeps the answer, and nothing about the request reaches another site. Errors carry these too. */
export const PRIVATE_HEADERS = {
  'Cache-Control': 'no-store',
  Pragma: 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
} as const;

export function withPrivateHeaders(response: Response): Response {
  Object.entries(PRIVATE_HEADERS).forEach(([name, value]) => response.headers.set(name, value));
  return response;
}

/**
 * Each kind of export has a counter of its own, so that one does not use up the other. The person first:
 * their own refused attempts must not use up the quota of the organization.
 */
export async function consumeExportQuota(rateLimit: RateLimitPort, { orgId, userId }: Actor, kind: 'incomplete' | 'cycle_seal'): Promise<void> {
  const limits = [
    [`${kind}.export:user:${userId}`, INCOMPLETE_EXPORT_USER_DAILY_MAX],
    [`${kind}.export:org`, INCOMPLETE_EXPORT_ORG_DAILY_MAX],
  ] as const;
  for (const [key, limit] of limits) {
    const { allowed, retryAfterSec } = await rateLimit.consume(orgId, key, limit, DAY_S);
    if (!allowed) {
      throw new ApiError(429, 'export_limit_reached', 'The daily number of exports is used up. Try again tomorrow.', {
        'Retry-After': String(retryAfterSec),
      });
    }
  }
}

export interface CsvDownload {
  watermark: CsvWatermark;
  header: readonly string[];
  rows: Parameters<typeof toCsv>[2];
  /** The file itself has a fixed format, so the page has to be told that rows are missing. */
  isPartial: boolean;
}

export function csvDownload(name: string, { watermark, header, rows, isPartial }: CsvDownload): Response {
  const filename = csvFilename(`${name}-${watermark.programSlug}-${watermark.exportedAt.toISOString().slice(0, 10)}`);
  return new Response(toCsv(watermark, header, rows), {
    headers: {
      ...PRIVATE_HEADERS,
      'Content-Type': CSV_CONTENT_TYPE,
      'Content-Disposition': `attachment; filename="${filename}"`,
      'X-Waggle-Partial': String(isPartial),
    },
  });
}
