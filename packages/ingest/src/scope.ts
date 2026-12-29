import { type FrozenConnectorManifest, isConversionManifest, readStoredManifest } from '@waggle/connector-sdk';
import type { IngestAuthContext } from '@waggle/contracts/domain';
import type { WebEnv } from '@waggle/contracts/env';
import { type Database, type TenantTx, withTenantTx } from '@waggle/db';
import type { Kysely } from 'kysely';
import { IngestRequestError } from './errors';
import type { Warnings } from './warnings';

export type IngestEnv = Pick<WebEnv, 'CLICK_REF_EDGE_KEYS_JSON' | 'CLICK_REF_ORIGIN_KEYS_JSON' | 'ERASURE_LEDGER_KEYS_JSON'>;

export interface ProgramScope {
  id: string;
  timezone: string;
  allowBareFallback: boolean;
}

export interface Stage {
  id: string;
  isReversible: boolean;
  isRepeatable: boolean;
  supportsSectionProgress: boolean;
  /** Section position by key. */
  sections: ReadonlyMap<string, number>;
}

/** Everything the event handlers need to know about the batch. Fixed for its duration. */
export interface BatchScope {
  orgId: string;
  connectorId: string;
  program: ProgramScope;
  manifest: FrozenConnectorManifest;
  stages: ReadonlyMap<string, Stage>;
  sentAt: string;
  receivedAt: Date;
  env: IngestEnv;
  warnings: Warnings;
}

/**
 * Resolves the program named by the batch and checks that this key and its connection may write to it
 * (V3 §4.1). The connection comes first: a key without a usable connection learns nothing about programs.
 */
export async function loadBatchScope(
  deps: { db: Kysely<Database>; env: IngestEnv },
  ctx: IngestAuthContext,
  batch: { program_key: string; sent_at: string },
  warnings: Warnings,
): Promise<BatchScope> {
  return withTenantTx(deps.db, ctx.orgId, async (trx) => {
    const connection = await trx
      .selectFrom('connection')
      .select(['program_id', 'status', 'capability_manifest_json'])
      .where('org_id', '=', ctx.orgId)
      .where('id', '=', ctx.connectorId)
      .executeTakeFirst();
    if (connection?.status !== 'active') throw new IngestRequestError(403, 'forbidden_scope');
    const { manifest } = readStoredManifest(connection.capability_manifest_json);
    if (!isConversionManifest(manifest)) throw new IngestRequestError(403, 'forbidden_scope');

    const program = await trx
      .selectFrom('program')
      .select(['id', 'timezone', 'allow_bare_fallback'])
      .where('org_id', '=', ctx.orgId)
      .where('slug', '=', batch.program_key)
      .executeTakeFirst();
    if (!program) throw new IngestRequestError(422, 'unknown_program_key');
    const boundElsewhere = [ctx.apiKeyProgramId, connection.program_id].some((bound) => bound !== null && bound !== program.id);
    if (boundElsewhere) throw new IngestRequestError(403, 'forbidden_scope');

    return {
      orgId: ctx.orgId,
      connectorId: ctx.connectorId,
      program: { id: program.id, timezone: program.timezone, allowBareFallback: program.allow_bare_fallback },
      manifest,
      stages: await loadStages(trx, ctx.orgId, program.id),
      sentAt: batch.sent_at,
      receivedAt: new Date(ctx.receivedAt),
      env: deps.env,
      warnings,
    };
  });
}

async function loadStages(trx: TenantTx, orgId: string, programId: string): Promise<ReadonlyMap<string, Stage>> {
  const stages = await trx
    .selectFrom('program_stage')
    .select(['id', 'key', 'is_reversible', 'is_repeatable', 'supports_section_progress'])
    .where('org_id', '=', orgId)
    .where('program_id', '=', programId)
    .execute();
  const sections = await trx
    .selectFrom('program_stage_section')
    .select(['stage_id', 'section_key', 'position'])
    .where('org_id', '=', orgId)
    .where('program_id', '=', programId)
    .execute();
  return new Map(
    stages.map((stage) => [
      stage.key,
      {
        id: stage.id,
        isReversible: stage.is_reversible,
        isRepeatable: stage.is_repeatable,
        supportsSectionProgress: stage.supports_section_progress,
        sections: new Map(sections.filter((s) => s.stage_id === stage.id).map((s) => [s.section_key, s.position])),
      },
    ]),
  );
}
