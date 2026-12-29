import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createHarness, type Harness, idOf, TENANTS } from '../programs/_shared/testing';
import { createStageHandlers } from './handlers';

// Life cycle, primary goal and sections. Repeatability and used stages: identity.db.test.ts. Roles,
// tenants and malformed ids: programs/_shared/access.db.test.ts.

const ORG = TENANTS.hive.org_id;
const PROGRAM = idOf('hive', 'program');
const OTHER_PROGRAM = idOf('hive', 'program', { series_key: undefined }); // the organization's second program has no series
const stageId = (key: string) => idOf('hive', 'program_stage', { key });
let harness: Harness;

beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

interface Stage {
  id: string;
  key: string;
  position: number;
  is_primary_goal: boolean;
  sections: { section_key: string; label: string; position: number }[];
}

const valid = (key: string, extra: Record<string, unknown> = {}) => ({
  program_id: PROGRAM, key, label: 'Interview', position: 20, stage_kind: 'subject_conversion', is_terminal: false, is_reversible: true, is_funnel_eligible: true,
  is_repeatable: false, is_decision_blind: false, supports_section_progress: false, ...extra,
});

const list = async (programId = PROGRAM): Promise<Stage[]> =>
  (await call(createStageHandlers(harness.deps).collection.GET, { query: { program_id: programId } })).body.items;
const create = (body: unknown) => call(createStageHandlers(harness.deps).collection.POST, { body });
const read = (id: string) => call(createStageHandlers(harness.deps).item.GET, { id });
const patch = (id: string, body: unknown) => call(createStageHandlers(harness.deps).item.PATCH, { id, body });
const remove = (id: string) => call(createStageHandlers(harness.deps).item.DELETE, { id });
const goals = async (programId = PROGRAM) => (await list(programId)).filter((stage) => stage.is_primary_goal).map(({ key }) => key);

describe('stages', () => {
  it('can be created, read, changed and deleted, sections included', async () => {
    const sections = [{ section_key: 'basics', label: 'Basics', position: 1 }, { section_key: 'details', label: 'Details', position: 2 }];
    const { status, body } = await create(valid('lifecycle', { supports_section_progress: true, sections }));
    expect(status).toBe(201);
    expect(body).toEqual({ id: body.id, ...valid('lifecycle'), supports_section_progress: true, is_primary_goal: false, entry_semantics: 'first_entry_only', sections });
    expect((await read(body.id)).body).toEqual(body);

    const change = { label: 'Call', position: 21, is_terminal: true };
    expect(await patch(body.id, change)).toMatchObject({ status: 200, body: { ...body, ...change } });

    expect(await remove(body.id)).toMatchObject({ status: 204, body: null });
    expect((await read(body.id)).status).toBe(404);
    expect(await harness.sql(ORG, 'select 1 from program_stage_section where stage_id = $1', [body.id])).toEqual([]);
  });

  it('are listed in order of position for their own program only', async () => {
    const stages = await list();
    expect(stages.map(({ key }) => key)).toEqual(['account_created', 'started', 'submitted', 'checked_in']);
    expect(await list(OTHER_PROGRAM)).toEqual([]);
  });

  it('have a unique key inside their program', async () => {
    expect((await create(valid('submitted'))).status).toBe(409);
    expect((await patch(stageId('checked_in'), { key: 'submitted' })).status).toBe(409);
    expect((await read(stageId('checked_in'))).body.key).toBe('checked_in');
  });

  it.each([{ stage_kind: 'pipeline' }, { key: 'Two words' }, { position: 1.5 }, { is_terminal: 'yes' }, { label: '' }])('answer 400 to %j', async (body) => {
    expect((await create({ ...valid('invalid'), ...body })).status).toBe(400);
    expect((await patch(stageId('checked_in'), body)).status).toBe(400);
  });
});

describe('the primary goal', () => {
  it('cannot be claimed by a second new stage', async () => {
    expect(await create(valid('second_goal', { is_primary_goal: true }))).toMatchObject({ status: 409, body: { error: { code: 'primary_goal_exists' } } });
    expect(await goals()).toEqual(['submitted']);
    expect((await list()).map(({ key }) => key)).not.toContain('second_goal');
  });

  it('is counted per program', async () => {
    expect((await create(valid('goal', { program_id: OTHER_PROGRAM, is_primary_goal: true }))).status).toBe(201);
    expect((await create(valid('goal_2', { program_id: OTHER_PROGRAM, is_primary_goal: true }))).status).toBe(409);
    expect(await goals()).toEqual(['submitted']);
  });

  it('moves with one PATCH, inside its program only', async () => {
    expect(await patch(stageId('checked_in'), { is_primary_goal: true })).toMatchObject({ status: 200, body: { is_primary_goal: true } });
    expect([await goals(), await goals(OTHER_PROGRAM)]).toEqual([['checked_in'], ['goal']]);
    expect((await patch(stageId('submitted'), { is_primary_goal: true })).status).toBe(200);
    expect(await goals()).toEqual(['submitted']);
  });

  it.each([
    ['a key that is taken', { key: 'started' }, 409],
    ['a stage that has no section progress', { sections: [{ section_key: 'basics', label: 'Basics', position: 1 }] }, 422],
  ])('stays where it was when the same PATCH fails on %s', async (_name, broken, status) => {
    expect((await patch(stageId('checked_in'), { is_primary_goal: true, ...broken })).status).toBe(status);
    expect(await goals()).toEqual(['submitted']);
  });

  it('is still exactly one stage after concurrent moves', async () => {
    const answers = await Promise.all(['started', 'checked_in', 'account_created'].map((key) => patch(stageId(key), { is_primary_goal: true })));
    const statuses = answers.map(({ status }) => status);
    expect(statuses).toContain(200);
    expect(statuses.every((status) => status === 200 || status === 409)).toBe(true);
    expect(await goals()).toHaveLength(1);
    expect((await patch(stageId('submitted'), { is_primary_goal: true })).status).toBe(200);
  });
});

describe('sections', () => {
  const section = (section_key: string, position = 1) => ({ section_key, label: 'Section', position });
  const started = async (): Promise<Stage> => (await read(stageId('started'))).body;

  it.each(['account_created', 'account-created', 'account_creation'])('cannot be account creation (%s)', async (key) => {
    const before = await started();
    expect(before.sections.length).toBeGreaterThan(0);
    expect((await patch(before.id, { sections: [...before.sections, section(key, 9)] })).status).toBe(422);
    expect(await started()).toEqual(before);
  });

  it('cannot be account creation in a program without such a stage', async () => {
    const program = { program_id: OTHER_PROGRAM, supports_section_progress: true };
    expect((await create(valid('with_account', { ...program, sections: [section('account_created')] }))).status).toBe(422);
    expect((await list(OTHER_PROGRAM)).map(({ key }) => key)).not.toContain('with_account');
  });

  it('are replaced as a whole and returned in order of position', async () => {
    const { id } = (await create(valid('replaced', { supports_section_progress: true, sections: [section('basics'), section('details', 2)] }))).body;
    const next = [section('team', 1), { ...section('basics', 2), label: 'Renamed' }];
    expect((await patch(id, { sections: [...next].reverse() })).body.sections).toEqual(next);
    expect((await read(id)).body.sections).toEqual(next);
    expect((await patch(id, { label: 'Sections untouched' })).body.sections).toEqual(next);
  });

  it('exist only on a stage with section progress, each key once', async () => {
    expect((await create(valid('no_progress', { sections: [section('basics')] }))).status).toBe(422);
    expect((await create(valid('twice', { supports_section_progress: true, sections: [section('basics'), section('basics', 2)] }))).status).toBe(422);
    expect((await list()).filter(({ key }) => ['no_progress', 'twice'].includes(key))).toEqual([]);
  });

  it.each([{ answer: 'text' }, { file_url: 'https://files.example.invalid/1' }, { label: '' }, { section_key: 'Two words' }])(
    'hold labels, never answers or files: %j is a 400', async (extra) => {
      const body = valid('answers', { supports_section_progress: true, sections: [{ ...section('basics'), ...extra }] });
      expect((await create(body)).status).toBe(400);
    },
  );
});
