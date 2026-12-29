import type { QrRendererPort } from '@waggle/contracts/ports';
import { type TenantTx, withTenantTx } from '@waggle/db';
import { canonicalQrUrl, QrInputError } from '@waggle/qr';
import { sql } from 'kysely';
import { z } from 'zod';
import { authenticate, authorizeRow, parseId, READ_ROLES } from '../../programs/_shared/access';
import { notFound, readQuery, route, type RouteDeps, unprocessable } from '../../programs/_shared/http';

export type QrDeps = RouteDeps & { qrRenderer: QrRendererPort };

/** Other parameters are ignored, because `org_id` may be one of them. */
const QrQuerySchema = z.object({
  format: z.enum(['svg', 'png']).default('svg'),
  /** Pixels per side of a PNG. An SVG has no size. */
  size: z.enum(['1024', '2048']).default('1024').transform((value) => (value === '2048' ? 2048 : 1024)),
  ecc: z.enum(['Q', 'M']).optional(),
});

/** Downloads the code of a link. It always holds the bare canonical short link, never an alias (V3 §2.1, §7.3). */
export function createQrHandler(injected?: QrDeps) {
  return route<QrDeps, { placementRefId: string }>(injected, async (request, deps, { placementRefId }) => {
    const actor = await authenticate(request, deps);
    await authorizeRow(deps, actor, READ_ROLES, 'placement_ref', placementRefId);
    const { format, size, ecc } = readQuery(request, QrQuerySchema);
    const link = await withTenantTx(deps.db, actor.orgId, (trx) => findCanonicalLink(trx, actor.orgId, parseId(placementRefId)));
    const url = printableUrl(link.hostname, link.code);

    if (format === 'svg') return download(await deps.qrRenderer.renderSvg(url, ecc ?? 'Q'), 'image/svg+xml; charset=utf-8', `qr-${link.code}.svg`);
    // 1024 px is meant for screens, where M is enough. Print needs the stronger Q (V3 §7.3).
    const png = await deps.qrRenderer.renderPng(url, ecc ?? (size === 1024 ? 'M' : 'Q'), size);
    return download(new Uint8Array(png), 'image/png', `qr-${link.code}-${size}.png`);
  });
}

async function findCanonicalLink(trx: TenantTx, orgId: string, placementId: string): Promise<{ hostname: string; code: string }> {
  return trx
    .selectFrom('placement_ref as p')
    .innerJoin('short_binding as b', (join) => join.onRef('b.org_id', '=', 'p.org_id').onRef('b.placement_ref_id', '=', 'p.id'))
    .innerJoin('host as h', 'h.id', 'b.host_id')
    .innerJoin('organization as o', 'o.id', 'p.org_id')
    .select(['h.hostname', 'b.code'])
    .where('p.org_id', '=', orgId)
    .where('p.id', '=', placementId)
    .where('p.status', '=', 'active')
    .where('b.code_kind', '=', 'canonical')
    .where('b.status', '=', 'active')
    .where('h.status', '=', 'active')
    .orderBy(sql`(b.host_id = o.default_host_id) desc nulls last`)
    .orderBy('b.id')
    .limit(1)
    .executeTakeFirstOrThrow(notFound);
}

function printableUrl(hostname: string, code: string): string {
  try {
    return canonicalQrUrl(hostname, code);
  } catch (error) {
    if (!(error instanceof QrInputError)) throw error;
    throw error.code === 'too_long'
      ? unprocessable('qr_url_too_long', 'The host name of this short link is too long for a QR code.')
      : unprocessable('qr_url_invalid', 'This short link cannot be turned into a QR code.');
  }
}

/** The headers keep a browser that opens the file on this origin from treating it as a page. */
function download(body: string | Uint8Array<ArrayBuffer>, contentType: string, filename: string): Response {
  return new Response(body, {
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  });
}
