import { describe, expect, it } from 'vitest';
import { programSettings } from '../testing';
import { EMPTY_PROGRAM, programCreateBody, programFields, programPatchBody } from './program-form';

const program = programSettings();
const valid = { ...EMPTY_PROGRAM, name: 'Spring', slug: 'spring', timezone: 'Europe/Berlin', currency: 'eur', audience_age_policy: 'adult_18_plus' as const };

describe('programCreateBody', () => {
  it('keeps a missing labor rate, series and end as null', () => {
    expect(programCreateBody(valid)).toEqual({
      ok: true,
      body: {
        name: 'Spring', slug: 'spring', series_key: null, timezone: 'Europe/Berlin', currency: 'EUR', default_labor_rate_cents: null, current_state: 'pre_open',
        program_end_at: null, allow_bare_fallback: true, decision_blindness_enabled: false, audience_age_policy: 'adult_18_plus',
      },
    });
    expect(programCreateBody({ ...valid, default_labor_rate: '0' })).toMatchObject({ body: { default_labor_rate_cents: 0 } });
  });

  it('asks who the audience is, and names every other problem as well', () => {
    const read = programCreateBody({ ...EMPTY_PROGRAM, slug: 'Not A Slug', default_labor_rate: 'free' });
    expect(read.ok ? [] : Object.keys(read.errors).sort()).toEqual(['audience_age_policy', 'currency', 'default_labor_rate', 'name', 'slug', 'timezone']);
  });
});

describe('programPatchBody', () => {
  it('sends only what changed', () => {
    expect(programPatchBody(program, { ...programFields(program), name: 'Spring 2' })).toEqual({ ok: true, body: { name: 'Spring 2' } });
    expect(programPatchBody(program, programFields(program))).toMatchObject({ ok: false, errors: {} });
  });

  it('never names a field that needs a fresh sign-in, because those are privacy settings', () => {
    const everything = { ...programFields(program), name: 'X', slug: 'x', timezone: 'UTC', currency: 'USD', series_key: 's', default_labor_rate: '1', program_end_at: '' };
    const read = programPatchBody(program, everything);
    expect(read.ok ? Object.keys(read.body) : []).toEqual(['name', 'slug', 'series_key', 'timezone', 'currency', 'default_labor_rate_cents', 'program_end_at']);
  });
});
