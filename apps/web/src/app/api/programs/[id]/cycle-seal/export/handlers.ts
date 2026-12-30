import { EXPORT_STEP_UP_MAX_AGE_S, INCOMPLETE_EXPORT_MAX_ROWS } from '@waggle/contracts/constants';
import type { RateLimitPort } from '@waggle/contracts/ports';
import { type TenantTx, withTenantTx } from '@waggle/db';
import { z } from 'zod';
import { consumeExportQuota, csvDownload, withPrivateHeaders } from '../../../../incomplete/export';
import { ExportReasonSchema, readWrapper } from '../../../../incomplete/request';
import { authenticate, authorizeProgram, parseId, READ_ROLES, requireStepUp } from '../../../_shared/access';
import { conflict, notFound, route, type RouteDeps, type RouteHandler } from '../../../_shared/http';
import { loadSealedRollups, SealedPayloadSchema, type SealedValue, type SealFirewall } from '../sealed';

export interface CycleSealExportDeps extends RouteDeps {
  rateLimit: RateLimitPort;
  provenanceFirewall: SealFirewall;
}

const ExportSchema = z.strictObject({ reason: ExportReasonSchema });

/**
 * Downloads what remains of a sealed cycle (V3 §4.3, §5.4). It holds aggregates and no contact data, so it is
 * for everyone who may read the program. The audit log knows no such action, so the reason is in the file only.
 */
export function createCycleSealExportHandler(injected?: CycleSealExportDeps): RouteHandler<{ id: string }> {
  const handle = route<CycleSealExportDeps>(injected, async (request, deps, params) => {
    const actor = await authenticate(request, deps);
    const programId = await authorizeProgram(deps, actor, READ_ROLES, parseId(params.id));
    const { reason } = await readWrapper(request, ExportSchema);
    requireStepUp(deps, actor, EXPORT_STEP_UP_MAX_AGE_S);

    const seal = await withTenantTx(deps.db, actor.orgId, (trx) => loadSeal(trx, actor.orgId, programId, deps.provenanceFirewall));
    await consumeExportQuota(deps.rateLimit, actor, 'cycle_seal');

    const rows = seal.values.slice(0, INCOMPLETE_EXPORT_MAX_ROWS);
    // Which dimensions a value has depends on its metric, so each of them gets a column.
    const dimensions = [...new Set(rows.flatMap((row) => Object.keys(row.dimensions)))].sort();
    return csvDownload('cycle-seal', {
      watermark: {
        exportedBy: actor.userId, exportedAt: new Date(), programSlug: seal.slug, rowCount: rows.length, reason,
        filter: `seals=${share(seal.exported, seal.total)}|rows=${share(rows.length, seal.valueCount)}`,
      },
      header: ['sealed_at', 'checksum_sha256', 'metric_key', ...dimensions.map((name) => `dimension_${name}`), 'value', 'provenance'],
      // A withheld or uncosted value stays empty. It is unknown, not zero.
      rows: rows.map((row) => [
        row.sealedAt, row.checksum, row.metric_key, ...dimensions.map((name) => row.dimensions[name]), row.value, row.provenance,
      ]),
      isPartial: seal.exported < seal.total || rows.length < seal.valueCount,
    });
  });
  return async (request, context) => withPrivateHeaders(await handle(request, context));
}

const share = (part: number, all: number): string => (part === all ? 'all' : `${part}/${all}`);

interface ExportedValue extends SealedValue {
  sealedAt: string;
  checksum: string;
}

async function loadSeal(trx: TenantTx, orgId: string, programId: string, firewall: SealFirewall) {
  const program = await trx
    .selectFrom('program')
    .select(['slug', 'decision_blindness_enabled'])
    .where('org_id', '=', orgId)
    .where('id', '=', programId)
    .executeTakeFirstOrThrow(notFound);
  const { total, rollups } = await loadSealedRollups(trx, orgId, programId, firewall);
  if (total === 0) throw notFound();
  if (rollups.length === 0) throw conflict('seal_not_exportable', 'The sealed rows come from a source that must not be exported.');

  const all = rollups.flatMap(({ sealed_at, checksum_sha256, payload_json }): ExportedValue[] => {
    const payload = SealedPayloadSchema.safeParse(payload_json);
    // Leaving it out would pass off a part as the whole.
    if (!payload.success) throw conflict('seal_unreadable', 'The contents of this seal cannot be read. Ask an operator to check it.');
    return payload.data.rows.map((row) => ({ ...row, sealedAt: sealed_at.toISOString(), checksum: checksum_sha256 }));
  });
  const hidden = program.decision_blindness_enabled ? await blindStages(trx, orgId, programId) : new Set<string>();
  const values = all.filter(({ dimensions: { stage } }) => !stage || !hidden.has(stage));
  return { slug: program.slug, total, exported: rollups.length, values, valueCount: all.length };
}

/** A stage may have become decision-blind after the seal, and then its counts are hidden here like everywhere else. */
async function blindStages(trx: TenantTx, orgId: string, programId: string): Promise<Set<string>> {
  const stages = await trx
    .selectFrom('program_stage')
    .select('key')
    .where('org_id', '=', orgId)
    .where('program_id', '=', programId)
    .where('is_decision_blind', '=', true)
    .execute();
  return new Set(stages.map(({ key }) => key));
}
