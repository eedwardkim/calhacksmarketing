import { describe, expect, it } from 'vitest';
import { connection, PROGRAM_ID } from '../testing';
import { connectionCreateBody, connectionPatchBody, readConfig, secretBody } from './connection-form';

describe('readConfig', () => {
  it('reads an object and keeps null, which removes a name', () => {
    expect(readConfig('{"base_url": "https://origin.example.invalid", "old": null}')).toEqual({ base_url: 'https://origin.example.invalid', old: null });
    expect(readConfig('  ')).toBeNull();
  });
  it.each(['{', '[]', '"text"', 'null', '1', '{"Base": 1}', '{"a-b": 1}'])('refuses %s', (text) => {
    expect(readConfig(text)).toBeUndefined();
  });
});

it('creates a connection for one program or for the whole organization', () => {
  const values = { connector_type: 'webhook-generic', display_name: ' Shop ', program_id: PROGRAM_ID, config: '' };
  expect(connectionCreateBody(values)).toEqual({ ok: true, body: { connector_type: 'webhook-generic', display_name: 'Shop', program_id: PROGRAM_ID } });
  expect(connectionCreateBody({ ...values, program_id: '', config: '{"a": 1}' })).toMatchObject({ body: { program_id: null, config: { a: 1 } } });
  expect(connectionCreateBody({ connector_type: '', display_name: 'x'.repeat(121), program_id: '', config: '[' })).toMatchObject({
    ok: false, errors: { connector_type: expect.any(String), display_name: expect.any(String), config: expect.any(String) },
  });
});

it('patches only what changed, and a status only when somebody chose one', () => {
  const stored = connection({ status: 'pending' });
  const values = { display_name: 'Shop', program_id: PROGRAM_ID, config: '', status: '' as const };
  expect(connectionPatchBody(stored, values)).toMatchObject({ ok: false, message: 'Nothing has changed yet.' });
  expect(connectionPatchBody(stored, { ...values, status: 'active' })).toEqual({ ok: true, body: { status: 'active' } });
  expect(connectionPatchBody(stored, { ...values, program_id: '', config: '{"a": null}' })).toEqual({ ok: true, body: { program_id: null, config: { a: null } } });
});

it('sends a secret exactly as it was typed', () => {
  expect(secretBody({ secret_name: ' api_key ', value: ' a b\n' })).toEqual({ ok: true, body: { secret_name: 'api_key', value: ' a b\n' } });
  expect(secretBody({ secret_name: 'API KEY', value: '' })).toMatchObject({ ok: false, errors: { secret_name: expect.any(String), value: expect.any(String) } });
});
