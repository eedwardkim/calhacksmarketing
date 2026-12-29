import { createAttributionEnginePort } from '@waggle/attribution';
import { createAuthGuardPort, createRateLimitPort } from '@waggle/auth';
import { type ConnectorRegistry, createConnectorRegistry, webhookGenericConnector } from '@waggle/connector-sdk';
import { hiveConnector } from '@waggle/connectors-hive';
import type {
  AttributionEnginePort, AuthGuardPort, EdgePublisherPort, ErasureLedgerPort, IngestPipelinePort, MetricsEnginePort,
  ProvenanceFirewallPort, QrRendererPort, RateLimitPort, RegistrySnapshotPort, TrafficClassifierPort, VaultPort,
} from '@waggle/contracts/ports';
import type { Database } from '@waggle/db';
import { createEdgePublisherPort } from '@waggle/edge-client';
import { createErasureLedgerPort, createProvenanceFirewallPort } from '@waggle/governance';
import { createIngestPipelinePort, createRegistrySnapshotPort } from '@waggle/ingest';
import { createMetricsEnginePort } from '@waggle/metrics';
import { createQrRendererPort } from '@waggle/qr';
import { createTrafficClassifierPort } from '@waggle/traffic';
import { createVaultPort } from '@waggle/vault';
import type { Kysely } from 'kysely';
import { getDb } from './db';
import { getWebEnv } from './env';

/** R2ReplayNodePort is absent on purpose: it belongs to the worker. */
export interface WebContainer {
  db: Kysely<Database>;
  connectors: ConnectorRegistry;
  authGuard: AuthGuardPort;
  rateLimit: RateLimitPort;
  vault: VaultPort;
  edgePublisher: EdgePublisherPort;
  registrySnapshot: RegistrySnapshotPort;
  trafficClassifier: TrafficClassifierPort;
  qrRenderer: QrRendererPort;
  attribution: AttributionEnginePort;
  metrics: MetricsEnginePort;
  erasureLedger: ErasureLedgerPort;
  provenanceFirewall: ProvenanceFirewallPort;
  ingest: IngestPipelinePort;
}

let cached: WebContainer | undefined;

/**
 * Composition root. Lanes replace the factory inside their own package. The one list that grows here is
 * `connectors`: the integration owner appends every newly installed conversion connector to it.
 * A port whose lane has not landed throws PortNotImplementedError on first use, not at boot.
 */
export function getContainer(): WebContainer {
  if (cached) return cached;
  const env = getWebEnv();
  const db = getDb();
  const erasureLedger = createErasureLedgerPort({ env });
  cached = {
    db,
    connectors: createConnectorRegistry([webhookGenericConnector, hiveConnector]),
    authGuard: createAuthGuardPort({ db, env }),
    rateLimit: createRateLimitPort({ db }),
    vault: createVaultPort({ env }),
    edgePublisher: createEdgePublisherPort({ env }),
    registrySnapshot: createRegistrySnapshotPort({ db, env }),
    trafficClassifier: createTrafficClassifierPort(),
    qrRenderer: createQrRendererPort(),
    attribution: createAttributionEnginePort(),
    metrics: createMetricsEnginePort(),
    erasureLedger,
    provenanceFirewall: createProvenanceFirewallPort(),
    ingest: createIngestPipelinePort({ db, env, erasureLedger }),
  };
  return cached;
}
