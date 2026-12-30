import { ProgramSettingsSchema } from '@waggle/contracts/dtos';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createCostHandlers } from '../../app/api/costs/handlers';
import { createProgramHandlers } from '../../app/api/programs/handlers';
import { call, createHarness, type Harness } from '../../app/api/programs/_shared/testing';
import { createStageHandlers } from '../../app/api/stages/handlers';
import { createTagHandlers } from '../../app/api/tags/handlers';
import { createProgram } from '../../app/api/views/testing';
import { CostEntrySchema } from './costs/cost-entries';
import { costBody, costFields, EMPTY_COST } from './costs/cost-form';
import type { FormResult } from './form/checks';
import { EMPTY_PROGRAM, programCreateBody, programFields, programPatchBody } from './organization/program-form';
import { privacyFields, privacyPatchBody } from './privacy/privacy-form';
import { newStage, StageSchema, stageCreateBody, stageFields, stagePatchBody } from './stages/stage-form';
import { TagSchema, tagCreateBody, tagPatchBody } from './tags/tag-form';

// What the forms send, given to the real routes: their schemas are strict, so a wrong field name fails here.

let harness: Harness;
let programId: string;
let bucketId: string;
beforeAll(async () => {
  harness = await createHarness();
  const program = await createProgram(harness);
  programId = program.id;
  bucketId = program.bucket.alpha;
});
afterAll(() => harness?.close());

const bodyOf = <T>(read: FormResult<T>): T => {
  if (!read.ok) throw new Error(`the form has errors: ${JSON.stringify(read)}`);
  return read.body;
};

it('programs', async () => {
  const { collection, item } = createProgramHandlers(harness.deps);
  const values = { ...EMPTY_PROGRAM, name: 'Spring', slug: 'spring', timezone: 'Europe/Berlin', currency: 'EUR', audience_age_policy: 'adult_18_plus' as const };
  const created = await call(collection.POST, { body: bodyOf(programCreateBody({ ...values, default_labor_rate: '30', program_end_at: '2026-12-31T23:59' })) });
  expect(created.status).toBe(201);
  const program = ProgramSettingsSchema.parse(created.body);
  expect(program).toMatchObject({ default_labor_rate_cents: 3000, program_end_at: '2026-12-31T23:59:00.000Z', privacy_mode: 'M0', cookie_mode: 'off' });

  // The sign-in is old, and a change of the name alone does not need a new one.
  const old = { tenant: 'hive', role: 'owner', signedInSecondsAgo: 3600 } as const;
  const renamed = await call(item.PATCH, { caller: old, id: program.id, body: bodyOf(programPatchBody(program, { ...programFields(program), name: 'Spring 2' })) });
  expect([renamed.status, renamed.body.name]).toEqual([200, 'Spring 2']);

  const change = { ...privacyFields(program), privacy_mode: 'M2', cookie_mode: 'consent_gated', privacy_policy_version: '3' } as const;
  const privacy = bodyOf(privacyPatchBody(program, change));
  expect(await call(item.PATCH, { caller: old, id: program.id, body: privacy })).toMatchObject({ status: 403, body: { error: { code: 'step_up_required' } } });
  expect(await call(item.PATCH, { id: program.id, body: privacy })).toMatchObject({ status: 200, body: { privacy_mode: 'M2', cookie_mode: 'consent_gated' } });
});

it('stages', async () => {
  const { collection, item } = createStageHandlers(harness.deps);
  const sections = [{ section_key: 'about', label: 'About you', position: '1' }, { section_key: 'team', label: 'Team', position: '2' }];
  const values = { ...newStage(5), key: 'draft', label: 'Draft', supports_section_progress: true, sections };
  const created = await call(collection.POST, { body: bodyOf(stageCreateBody(programId, values)) });
  expect(created.status).toBe(201);
  const stage = StageSchema.parse(created.body);
  expect(stagePatchBody(stage, stageFields(stage))).toMatchObject({ ok: false }); // nothing is lost between answer and form

  const patched = await call(item.PATCH, { id: stage.id, body: bodyOf(stagePatchBody(stage, { ...stageFields(stage), is_primary_goal: true, sections: sections.slice(1) })) });
  expect(patched).toMatchObject({ status: 200, body: { is_primary_goal: true, sections: [{ section_key: 'team' }] } });
  const off = await call(item.PATCH, { id: stage.id, body: bodyOf(stagePatchBody(stage, { ...stageFields(stage), supports_section_progress: false })) });
  expect(off).toMatchObject({ status: 200, body: { sections: [] } });
});

it('tags', async () => {
  const { collection, item } = createTagHandlers(harness.deps);
  const created = await call(collection.POST, { body: bodyOf(tagCreateBody(programId, 'angle', { label: 'Free food', slug: 'free-food' })) });
  expect(created.status).toBe(201);
  const tag = TagSchema.parse(created.body);
  const patched = await call(item.PATCH, { id: tag.id, body: bodyOf(tagPatchBody(tag, { label: 'Snacks', status: 'deprecated' })) });
  expect(patched).toMatchObject({ status: 200, body: { label: 'Snacks', status: 'deprecated' } });
});

it('costs', async () => {
  const { POST } = createCostHandlers(harness.deps).collection;
  const values = { ...EMPTY_COST, target_id: bucketId, period_start: '2026-10-01', period_end: '2026-10-31', cash: '120.50' };
  const first = await call(POST, { body: bodyOf(costBody(programId, values)) });
  expect(first).toMatchObject({ status: 201, body: { superseded_ids: [], subset_period_warning: false } });
  const entry = CostEntrySchema.parse(first.body.entry);
  expect(entry).toMatchObject({ cash_cents: 12_050, labor_minutes: 0, labor_rate_cents_snapshot: null });

  const replacement = await call(POST, { body: bodyOf(costBody(programId, { ...costFields(entry), cash: '0' })) });
  expect(replacement).toMatchObject({ status: 201, body: { superseded_ids: [entry.id], entry: { cash_cents: 0 } } });

  const part = await call(POST, { body: bodyOf(costBody(programId, { ...values, entry_kind: 'actual', period_end: '2026-10-07', note: 'First week' })) });
  expect(part.body.subset_period_warning).toBe(true);
  const overhead = { ...values, scope_kind: 'shared_overhead' as const, target_id: '', drop_key: 'week-1', labor_minutes: '90', labor_rate: '30', in_kind: '1.05' };
  expect(await call(POST, { body: bodyOf(costBody(programId, overhead)) })).toMatchObject({ status: 201, body: { entry: { loaded_cents: 12_050 + 4_500 + 105 } } });
});
