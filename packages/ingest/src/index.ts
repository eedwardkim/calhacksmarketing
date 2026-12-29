import {
  createUnimplementedPort,
  type ErasureLedgerPort,
  type IngestPipelinePort,
  type RegistrySnapshotPort,
  type WebEnv,
} from '@waggle/contracts';
import type { Database } from '@waggle/db';
import type { Kysely } from 'kysely';

export interface IngestPipelinePortDeps {
  db: Kysely<Database>;
  /** Tombstone checks and event_dedupe.subject_id_hash share one hash (V3 §4.1). */
  erasureLedger: Pick<ErasureLedgerPort, 'hashSubjectId'>;
  /** Core settles ref signatures authoritatively at ingest (V3 §3.4). */
  env: Pick<WebEnv, 'CLICK_REF_EDGE_KEYS_JSON' | 'CLICK_REF_ORIGIN_KEYS_JSON'>;
}

export function createIngestPipelinePort(_deps: IngestPipelinePortDeps): IngestPipelinePort {
  return createUnimplementedPort<IngestPipelinePort>('IngestPipelinePort', 'L4');
}

export interface RegistrySnapshotPortDeps {
  db: Kysely<Database>;
  env: Pick<WebEnv, 'REGISTRY_SIGNING_KID' | 'REGISTRY_SIGNING_PRIVATE_KEY_B64' | 'CLICK_REF_EDGE_KEYS_JSON'>;
}

export function createRegistrySnapshotPort(_deps: RegistrySnapshotPortDeps): RegistrySnapshotPort {
  return createUnimplementedPort<RegistrySnapshotPort>('RegistrySnapshotPort', 'L4');
}
