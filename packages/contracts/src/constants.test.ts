import { describe, expect, it } from 'vitest';
import * as constants from './constants';
import {
  AUDIT_ACTIONS,
  CORE_TASK_NAMES,
  EVENT_TYPES,
  INGEST_PROVENANCES,
  PROVENANCES,
  REASON_CODES,
  REF_PARSE_CODES,
  ROLES,
} from './enums';

describe('Appendix B constants', () => {
  it('matches the frozen values that other packages derive from', () => {
    expect(constants.REF_ALPHABET).toHaveLength(32);
    expect(new Set(constants.REF_ALPHABET).size).toBe(32);
    expect(constants.REF_EPOCH_UNIX_S * 1000).toBe(Date.parse('2026-01-01T00:00:00Z'));
    expect(constants.REF_TOTAL_CHARS).toBe(7 + 1 + Math.ceil((constants.REF_SIG_BYTES * 8) / 5));
    expect(constants.SIGNED_CLICK_TTL_S).toBe(60 * 86_400);
    expect(constants.COOKIE_TTL_S).toBe(constants.SIGNED_CLICK_TTL_S);
    expect(constants.INGEST_MAX_BODY_BYTES).toBe(2 * 1024 * 1024);
    expect(constants.EDGE_INGEST_MAX_BODY_BYTES).toBe(1024 * 1024);
    expect(constants.SIGNING_SECRET_ENC_BYTES).toBe(1 + 1 + 12 + 32 + 16);
    expect(constants.CREDIT_TOTAL_MICROS).toBe(1_000_000);
    expect(constants.KEY_RETENTION_MIN_DAYS).toBe(74);
    expect(constants.LEDGER_KEY_RETENTION_MIN_DAYS).toBe(65);
  });

  it('retries the queue once per configured delay, for 26.5 minutes', () => {
    expect(constants.QUEUE_RETRY_DELAYS_S).toHaveLength(constants.QUEUE_MAX_RETRIES);
    expect(constants.QUEUE_RETRY_DELAYS_S.reduce((sum, s) => sum + s, 0)).toBe(1590);
  });

  it('keeps peak database connections at 25 of 35 (§10)', () => {
    const web = constants.POOL_WEB_MAX * 2;
    const worker = (constants.POOL_WORKER_MAX + 1) * 2;
    expect(web + worker + constants.POOL_MIGRATOR_MAX + 2).toBe(25);
  });

  it('lists the reserved slugs, banned bucket keys and enqueueable tasks', () => {
    expect(constants.RESERVED_SLUGS).toHaveLength(13);
    expect(constants.BANNED_SOURCE_BUCKET_KEYS).toHaveLength(4);
    expect(constants.ENQUEUEABLE_TASKS).toHaveLength(5);
    const workerOnly = CORE_TASK_NAMES.filter((task) => !constants.ENQUEUEABLE_TASKS.some((t) => t === task));
    expect(workerOnly).toEqual(['erasure.replay', 'edge.r2_replay', 'retention.purge', 'vault.rewrap']);
  });
});

describe('closed vocabularies', () => {
  it.each([
    ['reason codes', REASON_CODES, 31],
    ['ref parse codes', REF_PARSE_CODES, 12],
    ['audit actions', AUDIT_ACTIONS, 13],
    ['roles', ROLES, 8],
    ['provenances', PROVENANCES, 7],
    ['ingest provenances', INGEST_PROVENANCES, 4],
    ['event types', EVENT_TYPES, 7],
    ['worker tasks', CORE_TASK_NAMES, 9],
  ] as const)('has the frozen number of %s without duplicates', (_name, values, count) => {
    expect(values).toHaveLength(count);
    expect(new Set<string>(values).size).toBe(count);
  });
});
