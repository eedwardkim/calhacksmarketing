import { readFileSync } from 'node:fs';
import { ApiErrorDtoSchema } from '@waggle/contracts/dtos';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, toErrorResponse } from '../../../../lib/errors';
import { rejectIfInUse, translateDbError } from './db-errors';

const MIGRATIONS = new URL('../../../../../../../packages/db/migrations/', import.meta.url);
const schemaSql = ['0001_b0_core.sql', '0002_b0_hardening.sql'].map((name) => readFileSync(new URL(name, MIGRATIONS), 'utf8')).join('\n');

const UNIQUE = '23505';
const FOREIGN_KEY = '23503';
const CHECK = '23514';

/** What the driver throws: the message and the fields around it quote SQL and row values. */
const pgError = (code: string, constraint?: string) =>
  Object.assign(new Error('insert into "program" violates a rule for relation "program": leaky-value'), {
    code,
    constraint,
    schema: 'public',
    table: 'program',
    detail: 'Failing row contains (leaky-value). Key (org_id, slug)=(leaky-value) already exists.',
    where: 'SQL statement "select leaky-value"',
  });

const LISTED = [
  [UNIQUE, 'program_org_id_slug_key', 409, 'slug_taken'],
  [CHECK, 'program_slug_immutable', 409, 'program_slug_immutable'],
  [CHECK, 'program_mode_matrix', 422, 'cookie_mode_conflicts_with_privacy_mode'],
  [CHECK, 'program_under_18_forced_m0', 422, 'under_18_requires_m0'],
  [CHECK, 'enforce_review_window_mutex', 409, 'review_window_conflict'],
  [CHECK, 'cost_entry_currency_matches_program', 422, 'currency_mismatch'],
  [UNIQUE, 'uq_cost_entry_active', 409, 'cost_entry_conflict'],
  [UNIQUE, 'uq_program_stage_primary_goal', 409, 'primary_goal_exists'],
  [CHECK, 'source_bucket_key_not_computed', 422, 'computed_row_key'],
  [CHECK, 'campaign_period', 422, 'invalid_period'],
  [UNIQUE, 'uq_placement_ref_universal_default', 409, 'universal_default_exists'],
  [CHECK, 'placement_ref_no_tags_on_default', 422, 'tags_forbidden_on_default'],
  [CHECK, 'placement_ref_tag_dimension', 422, 'tag_dimension_mismatch'],
  [CHECK, 'placement_ref_published_form', 422, 'published_form_unavailable'],
  [CHECK, 'short_binding_host_available', 422, 'host_unavailable'],
  [UNIQUE, 'uq_short_binding_host_code', 409, 'code_unavailable'],
] as const;

const FALLBACKS = [
  [UNIQUE, 'campaign_org_id_program_id_key_key', 409],
  [UNIQUE, undefined, 409],
  [FOREIGN_KEY, 'placement_ref_org_id_program_id_campaign_id_fkey', 422],
  [CHECK, 'cost_entry_period', 422],
] as const;

async function answer(error: unknown) {
  const response = toErrorResponse(translateDbError(error));
  return { status: response.status, text: await response.text() };
}

const LEAKS = /leaky|insert into|select |relation|violates|public\.|Key \(|2350[35]|23514/i;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('translateDbError', () => {
  it.each(LISTED)('%s %s becomes %i %s', async (sqlState, constraint, status, code) => {
    const { status: actual, text } = await answer(pgError(sqlState, constraint));
    const { error } = ApiErrorDtoSchema.parse(JSON.parse(text));
    expect({ status: actual, code: error.code }).toEqual({ status, code });
    expect(error.message).not.toContain(constraint);
    expect(text).not.toMatch(LEAKS);
  });

  // PostgreSQL derives the one name that is missing here; programs/handlers.db.test.ts covers it.
  it.each(LISTED.filter(([, constraint]) => constraint !== 'program_org_id_slug_key'))('%s %s exists in the schema', (_sqlState, constraint) => {
    expect(schemaSql).toMatch(new RegExp(`\\b${constraint}\\b`));
  });

  it.each(FALLBACKS)('%s on an unlisted constraint (%s) becomes %i without naming it', async (sqlState, constraint, status) => {
    const { status: actual, text } = await answer(pgError(sqlState, constraint));
    expect(actual).toBe(status);
    expect(ApiErrorDtoSchema.safeParse(JSON.parse(text)).success).toBe(true);
    expect(text).not.toMatch(LEAKS);
    if (constraint) expect(text).not.toContain(constraint);
  });

  it('names no tenant when a short code is taken on a shared host', async () => {
    expect((await answer(pgError(UNIQUE, 'uq_short_binding_host_code'))).text).toContain('Code unavailable on this host');
  });

  it.each([
    ['a serialization failure', pgError('40001')],
    ['a missing privilege', pgError('42501')],
    ['a listed constraint under another SQLSTATE', pgError('55000', 'program_mode_matrix')],
    ['an ordinary error', new Error('leaky-value')],
    ['an ApiError', new ApiError(404, 'not_found', 'Not found.')],
    ['a string', 'leaky-value'],
    ['null', null],
    ['undefined', undefined],
  ])('returns %s unchanged', (_name, error) => {
    expect(translateDbError(error)).toBe(error);
  });

  it('leaves an unknown error to the generic 500, which leaks nothing to the client or the log', async () => {
    const { status, text } = await answer(pgError('40001'));
    expect(status).toBe(500);
    expect(text).not.toMatch(LEAKS);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toMatch(LEAKS);
  });
});

describe('rejectIfInUse', () => {
  it('passes a result through', async () => {
    expect(await rejectIfInUse(Promise.resolve('done'))).toBe('done');
  });

  it('turns a foreign key violation into 409 in_use', async () => {
    const error = await rejectIfInUse(Promise.reject(pgError(FOREIGN_KEY, 'cost_entry_org_id_fkey'))).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ status: 409, code: 'in_use' });
    expect((error as Error).message).not.toMatch(LEAKS);
  });

  it.each([UNIQUE, CHECK, '40001'])('rethrows %s unchanged', async (sqlState) => {
    const error = pgError(sqlState);
    await expect(rejectIfInUse(Promise.reject(error))).rejects.toBe(error);
  });
});
