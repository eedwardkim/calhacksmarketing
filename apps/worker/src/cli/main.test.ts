import { afterEach, describe, expect, it, vi } from 'vitest';
import { syntheticEnv } from '../testing/harness';
import { EXIT, main, parseCommand } from './main';

afterEach(() => vi.restoreAllMocks());

describe('parseCommand', () => {
  it('runs the queue without arguments, as the container does', () => {
    expect(parseCommand([], 'dlq')).toEqual({ mode: 'run-once' });
    expect(parseCommand(['run-once'], 'dlq')).toEqual({ mode: 'run-once' });
  });

  it('reads the operator commands', () => {
    expect(parseCommand(['erasure.replay'], 'dlq')).toEqual({ mode: 'erasure.replay' });
    expect(parseCommand(['erasure.replay', '--since', '2026-10-01T00:00:00Z'], 'dlq')).toEqual({ mode: 'erasure.replay', since: '2026-10-01T00:00:00Z' });
    expect(parseCommand(['edge.r2_replay', '--prefix', 'dlq/2026/10/01/04/', '--prefix', 'dlq/2026/10/01/05/'], 'dlq'))
      .toEqual({ mode: 'edge.r2_replay', prefixes: ['dlq/2026/10/01/04/', 'dlq/2026/10/01/05/'] });
  });

  it.each([
    [['erasure.reply']], [['run-once', '--since', '2026-10-01T00:00:00Z']], [['erasure.replay', '--since', 'yesterday']], [['erasure.replay', '--since', '2026-13-01T00:00:00Z']],
    [['erasure.replay', '--since', '2026-10-01T00:00:00+02:00']], [['erasure.replay', '--prefix', 'dlq/2026/10/01/04/']], [['erasure.replay', 'extra']],
    [['edge.r2_replay']], [['edge.r2_replay', '--prefix', 'dlq/2026/10/01/']], [['edge.r2_replay', '--prefix', 'dlq/2026/10/01/24/']], [['edge.r2_replay', '--prefix', 'quarantine/2026/10/01/04/']],
    [['edge.r2_replay', '--prefix', 'dlq/2026/10/01/04/', '--since', '2026-10-01T00:00:00Z']], [['--help']],
  ])('refuses %j', (argv) => expect(parseCommand(argv, 'dlq')).toBeNull());
});

describe('main', () => {
  it('names missing variables without their values', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { R2_DLQ_BUCKET: _, ...env } = syntheticEnv({ GIT_SHA: 'not a commit' });
    expect(await main([], env)).toBe(EXIT.usage);
    const output = JSON.stringify(error.mock.calls);
    expect(output).toContain('R2_DLQ_BUCKET');
    expect(output).not.toContain('not a commit');
  });

  it('explains itself after a wrong command and starts nothing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await main(['erase-everything'], syntheticEnv())).toBe(EXIT.usage);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Usage:'));
  });

  it('fails with a class when the database cannot be reached', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await main([], syntheticEnv({ WORKER_DATABASE_URL: 'postgresql://127.0.0.1:1/waggle' }))).toBe(EXIT.failed);
    expect(error).toHaveBeenCalledWith('[worker] ALERT run-once failed: ECONNREFUSED');
  });
});
