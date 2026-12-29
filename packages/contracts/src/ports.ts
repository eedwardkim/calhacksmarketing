import type {
  AttributionCreditRow,
  AttributionInput,
  CanonicalAggregateTable,
  CostBreakdown,
  CostEntry,
  CostScope,
  EdgeAuthContext,
  EdgeBatchRequest,
  EdgeBindingKvValue,
  EdgeHostKvValue,
  ErasureLedgerEntry,
  IngestAuthContext,
  IngestBatchRequest,
  IngestBatchResponse,
  ProgramStateKvValue,
  R2ShardRef,
  ReconciliationResult,
  ScrubbedQuarantineRecord,
  SealedInput,
  SealedRollupPayload,
  ShardResult,
  SignedRegistrySnapshot,
  SuppressedTable,
  VaultAad,
  WarmthInput,
  WarmthResult,
  WrappedSecretEnvelope,
} from './domain';
import type { Provenance, Role } from './enums';

// V3 §9.3 signatures, verbatim. Frozen: lanes implement these signatures and do not edit them.

export interface AuthGuardPort {
  requireSession(req: Request): Promise<{ userId: string; authTimeUnix: number }>;
  requireRole(ctx: { userId: string; orgId: string; programId?: string }, roles: Role[]): Promise<void>;
  assertOutreachAllowed(ctx: { userId: string; orgId: string; programId: string; requireExport?: boolean }): Promise<void>;
  assertStepUp(authTimeUnix: number, maxAgeSec: number, nowUnix: number): void;
}
export interface VaultPort {
  encryptSecret(aad: VaultAad, plaintext: Uint8Array): Promise<WrappedSecretEnvelope>; // web + worker
  decryptSecret(aad: VaultAad, env: WrappedSecretEnvelope): Promise<Uint8Array>;      // worker only
  rewrapSecret(aad: VaultAad, env: WrappedSecretEnvelope, targetWrapKid: number): Promise<WrappedSecretEnvelope>; // worker only
}
export interface EdgePublisherPort { // Node CF KV REST adapter in packages/edge-client (L2)
  publishHostMapping(hostname: string, h: EdgeHostKvValue): Promise<{ written: boolean }>;
  publishBinding(b: EdgeBindingKvValue, hostId: string, codeNorm: string): Promise<{ written: boolean }>;
  publishProgramState(programId: string, s: ProgramStateKvValue): Promise<{ written: boolean }>;
}
export interface RegistrySnapshotPort { // Node + PG + Ed25519 in packages/ingest (L4)
  buildRegistrySnapshot(orgId: string, programKey: string): Promise<SignedRegistrySnapshot>;
}
export interface TrafficClassifierPort { // Web Crypto safe in packages/traffic (L4, used by L2 edge)
  classify(input: { method: string; userAgent: string | null; headers: Record<string, string | undefined> }): {
    isPrefetch: boolean;
    trafficClass: 'human' | 'bot' | 'preview' | 'prefetch' | 'unknown';
    deviceClass: 'mobile' | 'tablet' | 'desktop' | 'webview' | 'unknown';
  };
  hashDailyIp(rawIp: string | null, dayUtc: string, saltBytes: Uint8Array): Promise<string | null>;
}
export interface R2ReplayNodePort { // Pure Node S3 HTTP + r2_replay_object status table (L6)
  listShards(prefix: string, continuationToken: string | null, limit: number): Promise<{ shards: R2ShardRef[]; nextToken: string | null }>;
  claimObject(bucketPrefix: string, objectKey: string, etag: string): Promise<'claimed' | 'already_completed' | 'busy'>;
  markObjectCompleted(bucketPrefix: string, objectKey: string, etag: string, stats: { processed: number; quarantined: number }): Promise<void>;
  markObjectFailed(bucketPrefix: string, objectKey: string, etag: string, errorClass: string): Promise<void>;
  replayShard(shard: R2ShardRef, onRecord: (r: unknown, line: number) => Promise<'ok'|'dup'|'quarantine'>): Promise<ShardResult>;
  writeQuarantine(key: string, payload: ScrubbedQuarantineRecord): Promise<void>;
}
export interface QrRendererPort {
  renderSvg(urlUpper: string, ecc: 'M' | 'Q'): Promise<string>;
  renderPng(urlUpper: string, ecc: 'M' | 'Q', sizePx: 1024 | 2048): Promise<Uint8Array>;
  verifyDecode(bytes: Uint8Array, format: 'svg' | 'png', expectedUrlUpper: string): Promise<boolean>;
}
export interface AttributionEnginePort {
  computeRunCredits(input: AttributionInput): AttributionCreditRow[]; // pure, zero I/O
}
export interface MetricsEnginePort {
  computeCostBreakdown(entries: CostEntry[], scope: CostScope): CostBreakdown;
  computeWarmth(pop: 'subject' | 'contact_lead', input: WarmthInput): WarmthResult;
  computeReconciliation(originActive: number, coreActive: number): ReconciliationResult;
  applySuppression(table: CanonicalAggregateTable, minN: number): SuppressedTable;
}
export interface ErasureLedgerPort { // Restore-safe UUIDv7 keys, no integer sequence
  hashSubjectId(orgId: string, namespace: string, externalSubjectId: string, kid?: number): string;
  appendEntry(entry: Omit<ErasureLedgerEntry, 'entry_id'> & { entry_id?: string }): Promise<ErasureLedgerEntry>;
  listEntries(params: { orgId?: string; sinceIso: string; cursor?: string | null; limit?: number }): Promise<{ entries: ErasureLedgerEntry[]; nextCursor: string | null }>;
}
export interface ProvenanceFirewallPort {
  assertNoLinkedinTaint(inputProvenances: Iterable<Provenance>): void;
  filterAiMcpRows<T extends { provenance: Provenance }>(rows: T[]): T[];
  buildSealedRollup(inputs: SealedInput[]): SealedRollupPayload;
}
export interface IngestPipelinePort {
  ingestBatch(ctx: IngestAuthContext, batch: IngestBatchRequest): Promise<IngestBatchResponse>;
  ingestEdgeBatch(ctx: EdgeAuthContext, batch: EdgeBatchRequest): Promise<IngestBatchResponse>;
  checkTombstone(orgId: string, ledgerHash: string): Promise<boolean>;
}
export interface RateLimitPort {
  consume(orgId: string, bucketKey: string, limit: number, windowSec: number): Promise<{ allowed: boolean; retryAfterSec: number }>;
}
