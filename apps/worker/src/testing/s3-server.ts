import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { MemoryBucket } from '@waggle/governance/testing/memory-bucket';

const xml = (value: string) => value.replace(/[<>&"]/g, (character) => `&#${character.charCodeAt(0)};`);

/**
 * Test support: the part of the S3 protocol that the worker uses, over in-memory buckets. For processes of
 * their own, which nothing can be injected into.
 */
export async function serveS3(buckets: Readonly<Record<string, MemoryBucket>>): Promise<{ endpoint: string; close: () => void }> {
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const [, name = '', ...path] = decodeURIComponent(url.pathname).split('/');
      answer(buckets[name], path.join('/'), request.method ?? '', url.searchParams, request.headers['if-none-match'], Buffer.concat(chunks).toString())
        .then(({ status, body = '', headers = {} }) => void response.writeHead(status, headers).end(body), () => void response.writeHead(500).end());
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => void server.close() };
}

async function answer(
  bucket: MemoryBucket | undefined, key: string, method: string, query: URLSearchParams, ifNoneMatch: string | undefined, body: string,
): Promise<{ status: number; body?: string; headers?: Record<string, string> }> {
  if (!bucket) return { status: 404 };
  if (method === 'PUT') {
    if (ifNoneMatch === '*') return { status: (await bucket.create(key, body)) === 'created' ? 200 : 412 };
    await bucket.write(key, body);
    return { status: 200 };
  }
  if (method === 'DELETE') {
    await bucket.remove(key);
    return { status: 204 };
  }
  if (key) return bucket.keys(key).includes(key) ? { status: 200, body: bucket.text(key) } : { status: 404 };

  const prefix = query.get('prefix') ?? '';
  if (query.get('delimiter')) {
    const folders = (await bucket.listFolders(prefix)).map((folder) => `<CommonPrefixes><Prefix>${xml(folder)}</Prefix></CommonPrefixes>`);
    return listing(folders.join(''), null);
  }
  const { objects, nextToken } = await bucket.list({
    prefix, pageToken: query.get('continuation-token'), limit: Number(query.get('max-keys') ?? 1000), startAfter: query.get('start-after') ?? undefined,
  });
  return listing(objects.map((object) =>
    `<Contents><Key>${xml(object.key)}</Key><ETag>${xml(object.etag)}</ETag><Size>${object.sizeBytes}</Size><LastModified>${object.lastModified}</LastModified></Contents>`).join(''), nextToken);
}

function listing(content: string, nextToken: string | null) {
  const next = nextToken === null ? '' : `<NextContinuationToken>${nextToken}</NextContinuationToken>`;
  return {
    status: 200, headers: { 'content-type': 'application/xml' },
    body: `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>${nextToken !== null}</IsTruncated>${next}${content}</ListBucketResult>`,
  };
}
