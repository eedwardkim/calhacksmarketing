import { v7 as uuidv7 } from 'uuid';
import { describe, expect, it, vi } from 'vitest';
import { fakeBucket } from '../test/fakes';
import { shardKey, writeShard } from './shards';

vi.mock(import('uuid'), { spy: true });

const NOW = new Date('2026-03-04T05:06:07.890Z');
const BATCH_ID = '01940000-0000-7000-8000-0000000000aa';

describe('shardKey', () => {
  it.each(['dlq/', 'dlq', '/dlq//', '', undefined])('ignores how the prefix %o is written', (prefix) => {
    expect(shardKey(prefix, NOW, BATCH_ID)).toBe(`dlq/2026/03/04/05/06/${BATCH_ID}.ndjson`);
  });

  it('keeps a nested prefix', () => {
    expect(shardKey('stage/dlq/', NOW, BATCH_ID)).toBe(`stage/dlq/2026/03/04/05/06/${BATCH_ID}.ndjson`);
  });
});

describe('writeShard', () => {
  it('writes one line per record under a new key each time', async () => {
    const { bucket, objects } = fakeBucket();
    const keys = [await writeShard(bucket, 'dlq/', [{ a: 1 }, { b: 'x\ny' }], NOW), await writeShard(bucket, 'dlq/', [{ a: 1 }], NOW)];
    expect(new Set(keys).size).toBe(2);
    expect(objects.get(keys[0] ?? '')).toBe('{"a":1}\n{"b":"x\\ny"}\n');
    expect(keys[0]).toMatch(/^dlq\/2026\/03\/04\/05\/06\/[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.ndjson$/);
  });

  it('tries another key when one is taken', async () => {
    const { bucket, objects } = fakeBucket();
    const taken = shardKey('dlq', NOW, BATCH_ID);
    objects.set(taken, 'earlier shard');
    vi.mocked(uuidv7).mockReturnValueOnce(BATCH_ID as never);
    const key = await writeShard(bucket, 'dlq', [{}], NOW);
    expect(key).not.toBe(taken);
    expect(objects).toEqual(new Map([[taken, 'earlier shard'], [key, '{}\n']]));
  });

  it('gives up rather than overwrite', async () => {
    const full = { put: async () => null } as unknown as R2Bucket;
    await expect(writeShard(full, 'dlq', [{}], NOW)).rejects.toThrow('no unused shard key');
  });
});
