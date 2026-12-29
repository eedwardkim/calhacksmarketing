import {
  createUnimplementedPort,
  type ErasureLedgerPort,
  type ProvenanceFirewallPort,
  type R2ReplayNodePort,
  type WebEnv,
  type WorkerEnv,
} from '@waggle/contracts';
import type { Database } from '@waggle/db';
import type { Kysely } from 'kysely';

export interface ErasureLedgerPortDeps {
  /** The access keys exist in the worker only. Web hashes and checks but never appends (V3 §8 #1). */
  env: Pick<
    WebEnv,
    | 'ERASURE_LEDGER_KEYS_JSON'
    | 'ERASURE_LEDGER_BACKEND'
    | 'ERASURE_LEDGER_AUTH_MODE'
    | 'ERASURE_LEDGER_BUCKET'
    | 'ERASURE_LEDGER_ENDPOINT'
    | 'ERASURE_LEDGER_CONTAINER'
    | 'ERASURE_LEDGER_ACCOUNT_URL'
  > &
    Partial<Pick<WorkerEnv, 'ERASURE_LEDGER_ACCESS_KEY_ID' | 'ERASURE_LEDGER_SECRET_ACCESS_KEY'>>;
}

export function createErasureLedgerPort(_deps: ErasureLedgerPortDeps): ErasureLedgerPort {
  return createUnimplementedPort<ErasureLedgerPort>('ErasureLedgerPort', 'L6');
}

/** Lineage checks over caller-supplied rows (V3 §8 #4), nothing to inject. */
export type ProvenanceFirewallPortDeps = Readonly<Record<string, never>>;

export function createProvenanceFirewallPort(_deps: ProvenanceFirewallPortDeps = {}): ProvenanceFirewallPort {
  return createUnimplementedPort<ProvenanceFirewallPort>('ProvenanceFirewallPort', 'L6');
}

export interface R2ReplayNodePortDeps {
  /** The app_worker pool: r2_replay_object is granted to that role alone (V3 §5.1). */
  db: Kysely<Database>;
  env: Pick<
    WorkerEnv,
    'R2_DLQ_BUCKET' | 'R2_DLQ_ENDPOINT' | 'R2_DLQ_PREFIX' | 'R2_DLQ_ACCESS_KEY_ID' | 'R2_DLQ_SECRET_ACCESS_KEY'
  >;
}

export function createR2ReplayNodePort(_deps: R2ReplayNodePortDeps): R2ReplayNodePort {
  return createUnimplementedPort<R2ReplayNodePort>('R2ReplayNodePort', 'L6');
}
