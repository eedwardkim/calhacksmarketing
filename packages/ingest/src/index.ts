import type { ErasureLedgerPort, IngestPipelinePort, RegistrySnapshotPort } from '@waggle/contracts/ports';
import { type Database, withTenantTx } from '@waggle/db';
import type { Kysely } from 'kysely';
import { ingestEdgeItems, ingestEventBatch } from './batch';
import { buildSignedSnapshot, type RegistryEnv } from './registry';
import type { IngestEnv } from './scope';
import { isTombstoned } from './subjects';

export { batchHttpStatus, ingestEdgeItems, ingestEventBatch } from './batch';
export { type UnknownRefCount, UnknownRefTally, upsertUnknownRefCounts } from './edge';
export { IngestRequestError, ProgramNotFoundError } from './errors';
export { findProgramId, matchesEtag, registrySnapshotEtag } from './registry';

export interface IngestPipelinePortDeps {
  db: Kysely<Database>;
  /**
   * Accepted but not called: ./ledger-hash computes the same keyed hash without I/O, so that ingest does not
   * depend on the ledger's storage being configured.
   */
  erasureLedger: Pick<ErasureLedgerPort, 'hashSubjectId'>;
  /** Core settles ref signatures authoritatively at ingest (V3 §3.4). */
  env: IngestEnv;
}

/** Both batch methods check every event again at runtime, so callers may pass events they did not parse. */
export function createIngestPipelinePort({ db, env }: IngestPipelinePortDeps): IngestPipelinePort {
  return {
    ingestBatch: (ctx, batch) => ingestEventBatch({ db, env }, ctx, batch),
    ingestEdgeBatch: (ctx, batch) => ingestEdgeItems(db, ctx, batch.events),
    checkTombstone: (orgId, ledgerHash) => withTenantTx(db, orgId, (trx) => isTombstoned(trx, orgId, [ledgerHash])),
  };
}

export interface RegistrySnapshotPortDeps {
  db: Kysely<Database>;
  env: RegistryEnv;
}

export function createRegistrySnapshotPort(deps: RegistrySnapshotPortDeps): RegistrySnapshotPort {
  return { buildRegistrySnapshot: (orgId, programKey) => buildSignedSnapshot(deps, orgId, programKey) };
}
