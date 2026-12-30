import { describe, expect, it } from 'vitest';
import { PROGRAM_ID } from '../testing';
import { newStage, nextPosition, type Stage, stageCreateBody, stageFields, stagePatchBody } from './stage-form';

const stage: Stage = {
  id: '01940000-0000-7000-8003-000000000001', key: 'started', label: 'Started', position: 2, stage_kind: 'subject_conversion', is_primary_goal: false,
  is_terminal: false, is_funnel_eligible: true, is_reversible: false, is_repeatable: false, is_decision_blind: false, supports_section_progress: true,
  entry_semantics: 'first_entry_only', sections: [{ section_key: 'about', label: 'About you', position: 10 }, { section_key: 'team', label: 'Team', position: 20 }],
};
const fields = stageFields(stage);

describe('stageCreateBody', () => {
  it('names the program and leaves the derived entry semantics to the API', () => {
    const read = stageCreateBody(PROGRAM_ID, { ...newStage(3), key: 'joined', label: ' Joined ' });
    expect(read).toMatchObject({ ok: true, body: { program_id: PROGRAM_ID, key: 'joined', label: 'Joined', position: 3, sections: [] } });
    expect(read.ok && 'entry_semantics' in read.body).toBe(false);
  });

  it('names the row of a section that is not valid', () => {
    const sections = [{ section_key: 'a', label: 'A', position: '1' }, { section_key: 'a', label: '', position: 'x' }, { section_key: 'B', label: 'B', position: '3' }];
    const read = stageCreateBody(PROGRAM_ID, { ...newStage(1), key: 's', label: 'S', supports_section_progress: true, sections });
    expect(read.ok ? {} : read.errors).toEqual({
      'sections.1.section_key': 'Another section already has this key.',
      'sections.1.label': expect.any(String),
      'sections.1.position': expect.any(String),
      'sections.2.section_key': expect.any(String),
    });
  });

  it.each(['', '-1', '1.5', '10001'])('refuses the position %j', (position) => {
    expect(stageCreateBody(PROGRAM_ID, { ...newStage(1), key: 's', label: 'S', position })).toMatchObject({ ok: false, errors: { position: expect.any(String) } });
  });
});

describe('stagePatchBody', () => {
  it('sends only what changed, and the sections as one list', () => {
    expect(stagePatchBody(stage, fields)).toMatchObject({ ok: false, errors: {} });
    expect(stagePatchBody(stage, { ...fields, label: 'Begun' })).toEqual({ ok: true, body: { label: 'Begun' } });
    expect(stagePatchBody(stage, { ...fields, sections: fields.sections.slice(1) })).toEqual({ ok: true, body: { sections: [stage.sections[1]] } });
  });

  it('removes the sections together with section progress', () => {
    expect(stagePatchBody(stage, { ...fields, supports_section_progress: false })).toEqual({ ok: true, body: { supports_section_progress: false, sections: [] } });
  });
});

it('puts a new item after the last one', () => {
  expect([nextPosition([]), nextPosition(stage.sections), nextPosition([{ position: '7' }, { position: 'x' }])]).toEqual([1, 21, 8]);
});
