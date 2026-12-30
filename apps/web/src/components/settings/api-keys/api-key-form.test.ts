import { expect, it } from 'vitest';
import { PROGRAM_ID } from '../testing';
import { apiKeyBody, type ApiKeyFields, keyState } from './api-key-form';

const NOW = Date.parse('2026-10-01T00:00:00Z');
const CONNECTION_ID = '01940000-0000-7000-8005-000000000001';
const ingest: ApiKeyFields = { scope: 'ingest', program_id: '', connector_id: CONNECTION_ID, expires_at: '' };

it('binds a key to what was chosen, and to nothing else', () => {
  expect(apiKeyBody(ingest, NOW)).toEqual({ ok: true, body: { scope: 'ingest', program_id: null, connector_id: CONNECTION_ID, expires_at: null } });
  expect(apiKeyBody({ ...ingest, program_id: PROGRAM_ID, expires_at: '2026-10-02T00:00' }, NOW)).toMatchObject({
    body: { program_id: PROGRAM_ID, expires_at: '2026-10-02T00:00:00Z' },
  });
});

it('needs a connection only for sending events, and an expiry in the future', () => {
  expect(apiKeyBody({ ...ingest, connector_id: '' }, NOW)).toMatchObject({ ok: false, errors: { connector_id: expect.any(String) } });
  expect(apiKeyBody({ ...ingest, scope: 'query', connector_id: '' }, NOW)).toMatchObject({ ok: true, body: { connector_id: null } });
  expect(apiKeyBody({ ...ingest, expires_at: '2026-10-01T00:00' }, NOW)).toMatchObject({ ok: false, errors: { expires_at: 'Choose a moment in the future.' } });
});

it('tells a revoked key from an expired one', () => {
  const past = '2026-09-30T00:00:00Z';
  expect(keyState({ revoked_at: null, expires_at: null }, NOW)).toBe('active');
  expect(keyState({ revoked_at: null, expires_at: '2026-10-02T00:00:00Z' }, NOW)).toBe('active');
  expect(keyState({ revoked_at: null, expires_at: past }, NOW)).toBe('expired');
  expect(keyState({ revoked_at: past, expires_at: past }, NOW)).toBe('revoked');
});
