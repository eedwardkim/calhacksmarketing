export interface ListedObject {
  key: string;
  etag: string;
  sizeBytes: number;
  lastModified: string;
}

export interface ListQuery {
  prefix: string;
  /** Opaque, from the previous page. */
  pageToken: string | null;
  limit: number;
  /** First page only: a hint to skip keys up to this one. A bucket may ignore it. */
  startAfter?: string | undefined;
}

/** What this package needs from an S3-compatible bucket. Tests replace it with an in-memory copy. */
export interface ObjectBucket {
  list(query: ListQuery): Promise<{ objects: ListedObject[]; nextToken: string | null }>;
  /** The direct sub-folders of `prefix`, each with a trailing slash. */
  listFolders(prefix: string): Promise<string[]>;
  /** Fails when `etag` is given and the object has changed since. */
  read(key: string, etag?: string): Promise<Uint8Array>;
  write(key: string, body: string): Promise<void>;
  /** Never replaces an existing object. */
  create(key: string, body: string): Promise<'created' | 'exists'>;
  remove(key: string): Promise<void>;
}

export interface S3Location {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const JSON_TYPE = 'application/json';
const MAX_PAGE = 1000;

/**
 * An S3-compatible bucket over plain HTTP requests (V3 §9.3), used for Cloudflare R2 from Node.
 *
 * The SDK is loaded on first use: web imports this package for its hashing alone and has no bucket credentials.
 */
export function createS3Bucket(location: S3Location): ObjectBucket {
  const { bucket } = location;
  let loaded: ReturnType<typeof connect> | undefined;
  const s3 = () => (loaded ??= connect(location));

  return {
    async list({ prefix, pageToken, limit, startAfter }) {
      const { sdk, client } = await s3();
      const page = await client.send(
        new sdk.ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          MaxKeys: Math.min(limit, MAX_PAGE),
          ...(pageToken !== null ? { ContinuationToken: pageToken } : startAfter !== undefined ? { StartAfter: startAfter } : {}),
        }),
      );
      const objects = (page.Contents ?? []).flatMap((object) =>
        object.Key === undefined || object.ETag === undefined
          ? []
          : [{ key: object.Key, etag: object.ETag, sizeBytes: object.Size ?? 0, lastModified: (object.LastModified ?? new Date(0)).toISOString() }],
      );
      return { objects, nextToken: page.IsTruncated ? (page.NextContinuationToken ?? null) : null };
    },

    async listFolders(prefix) {
      const { sdk, client } = await s3();
      const folders: string[] = [];
      let token: string | undefined;
      do {
        const page = await client.send(new sdk.ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, Delimiter: '/', ContinuationToken: token }));
        folders.push(...(page.CommonPrefixes ?? []).flatMap((entry) => entry.Prefix ?? []));
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token !== undefined);
      return folders;
    },

    async read(key, etag) {
      const { sdk, client } = await s3();
      const { Body } = await client.send(new sdk.GetObjectCommand({ Bucket: bucket, Key: key, ...(etag === undefined ? {} : { IfMatch: etag }) }));
      return Body ? Body.transformToByteArray() : new Uint8Array(0);
    },

    async write(key, body) {
      const { sdk, client } = await s3();
      await client.send(new sdk.PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: JSON_TYPE }));
    },

    async create(key, body) {
      const { sdk, client } = await s3();
      try {
        await client.send(new sdk.PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: JSON_TYPE, IfNoneMatch: '*' }));
        return 'created';
      } catch (error) {
        if (httpStatus(error) === 412) return 'exists';
        throw error;
      }
    },

    async remove(key) {
      const { sdk, client } = await s3();
      await client.send(new sdk.DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
}

async function connect({ endpoint, accessKeyId, secretAccessKey }: S3Location) {
  const sdk = await import('@aws-sdk/client-s3');
  const client = new sdk.S3Client({
    region: 'auto',
    endpoint,
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
    maxAttempts: 3,
    // R2 does not implement the checksums that the SDK would otherwise add to every request.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    requestHandler: { connectionTimeout: 5_000, requestTimeout: 20_000 },
  });
  return { sdk, client };
}

function httpStatus(error: unknown): number | undefined {
  return (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
}
