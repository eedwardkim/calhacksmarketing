import { expect, it } from 'vitest';
import { PROGRAM_ID } from '../testing';
import { type Tag, tagCreateBody, tagPatchBody } from './tag-form';

const tag: Tag = { id: '01940000-0000-7000-8007-000000000001', dimension: 'angle', slug: 'free-food', label: 'Free food', status: 'active' };

it('creates a tag in one dimension', () => {
  expect(tagCreateBody(PROGRAM_ID, 'format', { label: ' Poster ', slug: 'poster' })).toEqual({
    ok: true, body: { program_id: PROGRAM_ID, dimension: 'format', label: 'Poster', slug: 'poster' },
  });
});

it.each(['', 'Free food', 'free--food', '-free', 'free-', 'free_food', 'x'.repeat(65)])('refuses the slug %j', (slug) => {
  expect(tagCreateBody(PROGRAM_ID, 'angle', { label: 'Free food', slug })).toMatchObject({ ok: false, errors: { slug: expect.any(String) } });
});

it('changes the label and the status, never the slug or the dimension', () => {
  expect(tagPatchBody(tag, { label: 'Snacks', status: 'deprecated' })).toEqual({ ok: true, body: { label: 'Snacks', status: 'deprecated' } });
  expect(tagPatchBody(tag, { label: 'Free food', status: 'active' })).toMatchObject({ ok: false });
});
