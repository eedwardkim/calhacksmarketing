import type { ContainerClient, ContainerListBlobFlatSegmentResponse, StoragePipelineOptions } from '@azure/storage-blob';
import type { WebEnv, WorkerEnv } from '@waggle/contracts/env';
import { GovernanceError } from './errors';
import { createManagedIdentity, type TokenSource } from './managed-identity';
import { createS3Bucket, type ObjectBucket } from './object-bucket';

/**
 * The write-once part of an object store. There is deliberately no overwrite and no delete: neither backend
 * grants them to the worker, and nothing in this package may ask for them.
 */
export type LedgerStore = Pick<ObjectBucket, 'listFolders' | 'read' | 'create'> & {
  list(query: Parameters<ObjectBucket['list']>[0]): Promise<{ keys: string[]; nextToken: string | null }>;
};

export type LedgerEnv = Pick<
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

/** Throws where the runtime cannot reach the ledger, as in web, which only hashes (V3 §8 #1). */
export function createLedgerStore(env: LedgerEnv): LedgerStore {
  if (env.ERASURE_LEDGER_BACKEND === 'azure_blob') {
    const { ERASURE_LEDGER_ACCOUNT_URL: accountUrl, ERASURE_LEDGER_CONTAINER: container } = env;
    if (env.ERASURE_LEDGER_AUTH_MODE !== 'managed_identity' || !accountUrl || !container) throw new GovernanceError('ledger_misconfigured');
    return createAzureLedgerStore({ accountUrl, container, identity: createManagedIdentity() });
  }
  const { ERASURE_LEDGER_ENDPOINT: endpoint, ERASURE_LEDGER_BUCKET: bucket } = env;
  const { ERASURE_LEDGER_ACCESS_KEY_ID: accessKeyId, ERASURE_LEDGER_SECRET_ACCESS_KEY: secretAccessKey } = env;
  if (env.ERASURE_LEDGER_AUTH_MODE !== 's3_keys' || !endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    throw new GovernanceError('ledger_misconfigured');
  }
  return createS3LedgerStore(createS3Bucket({ endpoint, bucket, accessKeyId, secretAccessKey }));
}

/**
 * The alternative for leaving Azure, and not an equal one. R2 has no S3 Object Lock: what keeps entries in
 * place is a bucket lock rule, which an account administrator can remove, or a token without delete
 * permission, which only stops this worker. Every write therefore also carries `If-None-Match: *`.
 */
export function createS3LedgerStore(bucket: ObjectBucket): LedgerStore {
  return {
    create: (key, body) => bucket.create(key, body),
    read: (key) => bucket.read(key),
    listFolders: (prefix) => bucket.listFolders(prefix),
    async list(query) {
      const { objects, nextToken } = await bucket.list(query);
      return { keys: objects.map((object) => object.key), nextToken };
    },
  };
}

export interface AzureLocation {
  accountUrl: string;
  container: string;
  identity: TokenSource;
  /** Replaces the network. */
  httpClient?: StoragePipelineOptions['httpClient'];
}

/**
 * The production default: a container with a time-based immutability policy. The worker's role can read and
 * add blobs, but neither overwrite nor delete one, and shared keys are switched off.
 */
export function createAzureLedgerStore({ accountUrl, container, identity, httpClient }: AzureLocation): LedgerStore {
  let loaded: Promise<ContainerClient> | undefined;
  const client = () => (loaded ??= connect({ accountUrl, container, identity, httpClient }));

  return {
    async create(key, body) {
      const blob = (await client()).getBlockBlobClient(key);
      try {
        await blob.upload(body, Buffer.byteLength(body), { conditions: { ifNoneMatch: '*' }, blobHTTPHeaders: { blobContentType: 'application/json' } });
        return 'created';
      } catch (error) {
        const { statusCode, code } = error as { statusCode?: number; code?: string };
        // An immutability policy answers 409 as well, but for a blob that exists either way.
        if (statusCode === 412 || (statusCode === 409 && code !== 'ContainerBeingDeleted')) return 'exists';
        throw error;
      }
    },

    async read(key) {
      return (await client()).getBlobClient(key).downloadToBuffer();
    },

    async listFolders(prefix) {
      const folders: string[] = [];
      for await (const item of (await client()).listBlobsByHierarchy('/', { prefix })) {
        if (item.kind === 'prefix') folders.push(item.name);
      }
      return folders;
    },

    async list({ prefix, pageToken, limit }) {
      const pages = (await client())
        .listBlobsFlat({ prefix })
        .byPage({ maxPageSize: limit, ...(pageToken === null ? {} : { continuationToken: pageToken }) });
      const { value: page } = (await pages.next()) as { value: ContainerListBlobFlatSegmentResponse | undefined };
      return { keys: page ? page.segment.blobItems.map((blob) => blob.name) : [], nextToken: page?.continuationToken || null };
    },
  };
}

async function connect({ accountUrl, container, identity, httpClient }: AzureLocation): Promise<ContainerClient> {
  const { BlobServiceClient } = await import('@azure/storage-blob');
  const options: StoragePipelineOptions = { retryOptions: { maxTries: 3, tryTimeoutInMs: 20_000 }, ...(httpClient ? { httpClient } : {}) };
  return new BlobServiceClient(accountUrl, identity, options).getContainerClient(container);
}
