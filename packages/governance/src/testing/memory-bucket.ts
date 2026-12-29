import { createHash } from 'node:crypto';
import type { ObjectBucket } from '../object-bucket';

interface StoredObject {
  body: string;
  etag: string;
  lastModified: string;
}

/** Test support: a bucket in memory with the ordering, paging and conditions of the real one. */
export interface MemoryBucket extends ObjectBucket {
  /** In key order, as a listing returns them. */
  keys(prefix?: string): string[];
  text(key: string): string;
  /** Puts an object there the way another writer would, with a time of its own. */
  put(key: string, body: string, lastModified?: string): void;
  /** Everything that is stored, for a search for values that must not be there. */
  dump(): string;
}

export function createMemoryBucket(): MemoryBucket {
  const objects = new Map<string, StoredObject>();
  const put: MemoryBucket['put'] = (key, body, lastModified = new Date().toISOString()) => {
    objects.set(key, { body, etag: `"${createHash('md5').update(body).digest('hex')}"`, lastModified });
  };
  const keys = (prefix = '') => [...objects.keys()].filter((key) => key.startsWith(prefix)).sort();
  const get = (key: string): StoredObject => {
    const found = objects.get(key);
    if (!found) throw Object.assign(new Error('no such object'), { name: 'NoSuchKey' });
    return found;
  };

  return {
    keys,
    put,
    text: (key) => get(key).body,
    dump: () => JSON.stringify([...objects]),
    async list({ prefix, pageToken, limit, startAfter }) {
      const after = pageToken === null ? startAfter : Buffer.from(pageToken, 'base64url').toString();
      const matching = keys(prefix).filter((key) => after === undefined || key > after);
      const page = matching.slice(0, limit);
      const last = page.at(-1);
      return {
        objects: page.map((key) => {
          const { body, etag, lastModified } = get(key);
          return { key, etag, lastModified, sizeBytes: Buffer.byteLength(body) };
        }),
        nextToken: matching.length > page.length && last !== undefined ? Buffer.from(last).toString('base64url') : null,
      };
    },
    async listFolders(prefix) {
      return [...new Set(keys(prefix).flatMap((key) => /^[^/]*\//.exec(key.slice(prefix.length)) ?? []))].map((folder) => prefix + folder);
    },
    async read(key, etag) {
      const object = get(key);
      if (etag !== undefined && etag !== object.etag) throw Object.assign(new Error('changed'), { name: 'PreconditionFailed' });
      return new TextEncoder().encode(object.body);
    },
    async write(key, body) {
      put(key, body);
    },
    async create(key, body) {
      if (objects.has(key)) return 'exists';
      put(key, body);
      return 'created';
    },
    async remove(key) {
      objects.delete(key);
    },
  };
}
