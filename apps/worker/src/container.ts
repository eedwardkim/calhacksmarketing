import { createAttributionEnginePort } from '@waggle/attribution';
import {
  assertDistinctConnectorTypes, type ConnectorRegistry, createConnectorRegistry, createDeliveryWebhookRegistry, type DeliveryWebhookRegistry,
  type HostResolver, webhookGenericConnector,
} from '@waggle/connector-sdk';
import { hiveConnector } from '@waggle/connectors-hive';
import { sendgridDeliveryWebhook, SendgridWebhookConfigSchema } from '@waggle/connectors-sendgrid';
import type { WorkerEnv } from '@waggle/contracts/env';
import type { AttributionEnginePort, ErasureLedgerPort, ProvenanceFirewallPort, R2ReplayNodePort, VaultPort } from '@waggle/contracts/ports';
import type { Database } from '@waggle/db';
import {
  createDlqBucket, createErasureLedgerPort, createProvenanceFirewallPort, createQuarantineStore, createR2ReplayNodePort, type QuarantineStore,
} from '@waggle/governance';
import { createVaultPort } from '@waggle/vault';
import type { Kysely } from 'kysely';
import type { ZodType } from 'zod';
import { type Outbound, createOutbound, systemResolver } from './outbound';
import type { SyncAdapter } from './tasks/connector-sync';

/** What the jobs use. Tests replace single members, above all the object stores and the network. */
export interface WorkerDeps {
  env: Pick<WorkerEnv, 'GIT_SHA' | 'VAULT_WRAP_PUBLIC_KID' | 'ERASURE_LEDGER_KEYS_JSON' | 'R2_DLQ_PREFIX'>;
  /** The app_worker pool. A job never asks for a second connection while it holds one. */
  db: Kysely<Database>;
  connectors: ConnectorRegistry;
  deliveryWebhooks: DeliveryWebhookRegistry;
  /** The complete configuration of a connector type, where it has one of its own. */
  requiredConfig: ReadonlyMap<string, ZodType>;
  /** Connectors that fetch data themselves. The installed ones are all sent to, so there are none yet. */
  syncAdapters: readonly SyncAdapter[];
  vault: Pick<VaultPort, 'decryptSecret' | 'rewrapSecret'>;
  attribution: AttributionEnginePort;
  erasureLedger: Pick<ErasureLedgerPort, 'appendEntry' | 'listEntries'>;
  firewall: ProvenanceFirewallPort;
  replay: R2ReplayNodePort;
  quarantine: QuarantineStore;
  resolveHost: HostResolver;
  outbound: Outbound;
}

export function createWorkerContainer(env: WorkerEnv, db: Kysely<Database>): WorkerDeps {
  // The same two lists as in web: a connection type that can be created there has to be testable here.
  const connectors = createConnectorRegistry([webhookGenericConnector, hiveConnector]);
  const deliveryWebhooks = createDeliveryWebhookRegistry([sendgridDeliveryWebhook]);
  assertDistinctConnectorTypes(connectors, deliveryWebhooks);
  const bucket = createDlqBucket(env);
  return {
    env,
    db,
    connectors,
    deliveryWebhooks,
    requiredConfig: new Map([[sendgridDeliveryWebhook.connectorType, SendgridWebhookConfigSchema]]),
    syncAdapters: [],
    vault: createVaultPort({ env }),
    attribution: createAttributionEnginePort(),
    erasureLedger: createErasureLedgerPort({ env }),
    firewall: createProvenanceFirewallPort(),
    replay: createR2ReplayNodePort({ db, env, bucket }),
    quarantine: createQuarantineStore(bucket),
    resolveHost: systemResolver,
    outbound: createOutbound(systemResolver),
  };
}
