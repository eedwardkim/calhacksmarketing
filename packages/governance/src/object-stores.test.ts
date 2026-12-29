import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import type { HttpHeaders, IHttpClient } from '@azure/storage-blob';
import { afterEach, describe, expect, it } from 'vitest';
import { createAzureLedgerStore, createLedgerStore, createS3LedgerStore } from './ledger-store';
import { createManagedIdentity } from './managed-identity';
import { createS3Bucket } from './object-bucket';

// What the two stores really send. An in-memory bucket cannot show whether a condition ever leaves the process.

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

interface Reply {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
}
type Seen = { method: string; path: string; query: URLSearchParams; headers: IncomingMessage['headers']; body: string };

async function serve(answer: (request: Seen) => Reply): Promise<{ endpoint: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const entry = { method: request.method ?? '', path: decodeURIComponent(url.pathname), query: url.searchParams, headers: request.headers, body: Buffer.concat(chunks).toString() };
      seen.push(entry);
      const { status = 200, headers = {}, body = '' } = answer(entry);
      response.writeHead(status, headers).end(body);
    });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const s3 = (endpoint: string) => createS3Bucket({ endpoint, bucket: 'ledger', accessKeyId: 'synthetic-id', secretAccessKey: 'synthetic-key' });

describe('createS3Bucket', () => {
  it('creates with If-None-Match and reports an object that is already there', async () => {
    let status = 200;
    const { endpoint, seen } = await serve(() => ({ status, body: status === 412 ? '<Error><Code>PreconditionFailed</Code></Error>' : '' }));
    const store = createS3LedgerStore(s3(endpoint));
    expect(await store.create('erasure/a.json', '{"a":1}')).toBe('created');
    status = 412;
    expect(await store.create('erasure/a.json', '{"a":2}')).toBe('exists');
    expect(seen.map(({ method, path, headers, body }) => [method, path, headers['if-none-match'], headers['content-type'], body])).toEqual([
      ['PUT', '/ledger/erasure/a.json', '*', 'application/json', '{"a":1}'],
      ['PUT', '/ledger/erasure/a.json', '*', 'application/json', '{"a":2}'],
    ]);
    expect(seen.some(({ headers }) => Object.keys(headers).some((name) => name.startsWith('x-amz-checksum')))).toBe(false);
  });

  it('passes other failures on', async () => {
    const { endpoint } = await serve(() => ({ status: 403, body: '<Error><Code>AccessDenied</Code></Error>' }));
    await expect(s3(endpoint).create('a', '')).rejects.toMatchObject({ name: 'AccessDenied' });
  });

  it('lists page by page with the token it was given, and reads only the version that was listed', async () => {
    const { endpoint, seen } = await serve(({ method, query, headers }) => {
      if (method === 'GET' && !query.has('list-type')) return headers['if-match'] === '"e1"' ? { body: 'line' } : { status: 412, body: '<Error><Code>PreconditionFailed</Code></Error>' };
      const isSecond = query.get('continuation-token') === 'opaque+/=';
      return {
        body: `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>${!isSecond}</IsTruncated>${isSecond ? '' : '<NextContinuationToken>opaque+/=</NextContinuationToken>'}
          <Contents><Key>dlq/${isSecond ? 2 : 1}</Key><LastModified>2026-10-01T00:00:00.000Z</LastModified><ETag>&quot;e1&quot;</ETag><Size>4</Size></Contents></ListBucketResult>`,
      };
    });
    const bucket = s3(endpoint);
    const first = await bucket.list({ prefix: 'dlq/', pageToken: null, limit: 5, startAfter: 'dlq/0' });
    expect(first).toEqual({ objects: [{ key: 'dlq/1', etag: '"e1"', sizeBytes: 4, lastModified: '2026-10-01T00:00:00.000Z' }], nextToken: 'opaque+/=' });
    expect(await bucket.list({ prefix: 'dlq/', pageToken: first.nextToken, limit: 5, startAfter: 'dlq/0' })).toMatchObject({ objects: [{ key: 'dlq/2' }], nextToken: null });
    expect(seen.map(({ query }) => [query.get('prefix'), query.get('max-keys'), query.get('start-after'), query.get('continuation-token')])).toEqual([
      ['dlq/', '5', 'dlq/0', null], ['dlq/', '5', null, 'opaque+/='],
    ]);
    expect(new TextDecoder().decode(await bucket.read('dlq/1', '"e1"'))).toBe('line');
    await expect(bucket.read('dlq/1', '"old"')).rejects.toThrow();
  });
});

describe('createAzureLedgerStore', () => {
  const setup = (answer: (request: { method: string; url: URL; headers: Record<string, string>; body: string }) => Reply) => {
    const seen: { method: string; url: URL; headers: Record<string, string>; body: string }[] = [];
    const httpClient: IHttpClient = {
      async sendRequest(request) {
        const entry = { method: request.method, url: new URL(request.url), headers: request.headers.toJson(), body: typeof request.body === 'string' ? request.body : '' };
        seen.push(entry);
        const { status = 200, headers = {}, body = '' } = answer(entry);
        return { request, status, headers: { toJson: () => headers } as HttpHeaders, bodyAsText: body, readableStreamBody: Readable.from([Buffer.from(body)]) };
      },
    };
    const identity = { getToken: async () => ({ token: 'synthetic-token', expiresOnTimestamp: Date.now() + 3_600_000 }) };
    return { seen, store: createAzureLedgerStore({ accountUrl: 'https://ledger.example.invalid', container: 'erasure-ledger', identity, httpClient }) };
  };

  it('uploads once with the identity of the worker and never overwrites', async () => {
    let reply: Reply = { status: 201 };
    const { store, seen } = setup(() => reply);
    expect(await store.create('erasure/a.json', '{"a":1}')).toBe('created');
    reply = { status: 409, headers: { 'x-ms-error-code': 'BlobAlreadyExists' } };
    expect(await store.create('erasure/a.json', '{"a":1}')).toBe('exists');
    expect(seen[0]).toMatchObject({ method: 'PUT', body: '{"a":1}', headers: { 'if-none-match': '*', authorization: 'Bearer synthetic-token', 'x-ms-blob-type': 'BlockBlob' } });
    expect(seen[0]?.url.pathname).toBe('/erasure-ledger/erasure/a.json');
    reply = { status: 403, headers: { 'x-ms-error-code': 'AuthorizationPermissionMismatch' } };
    await expect(store.create('erasure/a.json', '{}')).rejects.toMatchObject({ statusCode: 403 });
  });

  it('lists page by page', async () => {
    const page = (name: string, marker: string) => `<?xml version="1.0" encoding="utf-8"?><EnumerationResults ServiceEndpoint="https://ledger.example.invalid/" ContainerName="erasure-ledger">
      <Blobs><Blob><Name>${name}</Name><Properties><Content-Length>1</Content-Length></Properties></Blob></Blobs><NextMarker>${marker}</NextMarker></EnumerationResults>`;
    const { store, seen } = setup(({ url }) => ({ headers: { 'content-type': 'application/xml' }, body: url.searchParams.get('marker') === 'm1' ? page('erasure/b', '') : page('erasure/a', 'm1') }));
    const first = await store.list({ prefix: 'erasure/', pageToken: null, limit: 1 });
    expect(first).toEqual({ keys: ['erasure/a'], nextToken: 'm1' });
    expect(await store.list({ prefix: 'erasure/', pageToken: first.nextToken, limit: 1 })).toEqual({ keys: ['erasure/b'], nextToken: null });
    expect(seen.map(({ url }) => [url.searchParams.get('prefix'), url.searchParams.get('maxresults')])).toEqual([['erasure/', '1'], ['erasure/', '1']]);
  });
});

describe('createManagedIdentity', () => {
  it('asks the platform endpoint for the resource, without the scope suffix', async () => {
    const { endpoint, seen } = await serve(() => ({
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ access_token: 'synthetic-token', expires_on: String(Math.floor(Date.now() / 1000) + 3600) }),
    }));
    const identity = createManagedIdentity({ url: `${endpoint}/token`, header: 'synthetic-header' });
    expect((await identity.getToken('https://storage.example.invalid/.default'))?.token).toBe('synthetic-token');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.query.get('resource')).toBe('https://storage.example.invalid');
    expect(seen[0]?.headers['x-identity-header']).toBe('synthetic-header');
  });

  it('fails without repeating the answer', async () => {
    const { endpoint } = await serve(() => ({ status: 400, body: 'detail that must stay here' }));
    await expect(createManagedIdentity({ url: `${endpoint}/token`, header: 'x' }).getToken('https://storage.example.invalid/.default')).rejects.toMatchObject({ code: 'identity_unavailable' });
  });
});

describe('createLedgerStore', () => {
  const env = { ERASURE_LEDGER_KEYS_JSON: { active_kid: 1, keys: {} } };

  it.each([
    { ERASURE_LEDGER_BACKEND: 'r2_s3', ERASURE_LEDGER_AUTH_MODE: 's3_keys', ERASURE_LEDGER_BUCKET: 'b', ERASURE_LEDGER_ENDPOINT: 'https://ledger.example.invalid' },
    { ERASURE_LEDGER_BACKEND: 'azure_blob', ERASURE_LEDGER_AUTH_MODE: 's3_keys', ERASURE_LEDGER_CONTAINER: 'c', ERASURE_LEDGER_ACCOUNT_URL: 'https://ledger.example.invalid' },
    { ERASURE_LEDGER_BACKEND: 'azure_blob', ERASURE_LEDGER_AUTH_MODE: 'managed_identity', ERASURE_LEDGER_CONTAINER: 'c' },
  ] as const)('refuses an incomplete or mixed configuration %#', (location) => {
    expect(() => createLedgerStore({ ...env, ...location })).toThrow(expect.objectContaining({ code: 'ledger_misconfigured' }));
  });
});
