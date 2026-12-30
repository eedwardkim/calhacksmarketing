import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { assertSameOrigin, IncompleteExportSchema, IncompleteQuerySchema, IncompleteReminderSchema, readWrapper } from './request';

const APP = 'https://app.example.invalid/ignored/path';
const PROGRAM = '01940000-0000-7000-8002-000000000001';
const REMINDER = {
  program_id: PROGRAM, idempotency_key: '01940000-0000-7000-8099-000000000001', dry_run: true, template_key: 'finish_form',
  holdout_percent: 10, is_final_deadline: false, campaign_key: 'week-3', max_recipients: 100,
};

function request(headers: Record<string, string>, body: unknown = {}): Request {
  return new Request('https://app.example.invalid/api/incomplete', { method: 'POST', headers, body: JSON.stringify(body) });
}
const JSON_TYPE = { 'content-type': 'application/json' };
const read = <T>(schema: z.ZodType<T>, body: unknown) => readWrapper(request(JSON_TYPE, body), schema);

describe('assertSameOrigin', () => {
  it.each([
    {},
    { 'sec-fetch-site': 'same-origin' },
    { 'sec-fetch-site': 'none' },
    { origin: 'https://app.example.invalid' },
    { 'sec-fetch-site': 'same-origin', origin: 'https://app.example.invalid' },
  ])('accepts %o', (headers) => expect(() => assertSameOrigin(request(headers as Record<string, string>), APP)).not.toThrow());

  it.each([
    { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'same-site' },
    { origin: 'https://evil.example.invalid' },
    { origin: 'null' },
    { origin: 'http://app.example.invalid' },
    { origin: 'https://app.example.invalid:8443' },
    // One good header does not excuse the other.
    { 'sec-fetch-site': 'same-origin', origin: 'https://evil.example.invalid' },
    { 'sec-fetch-site': 'cross-site', origin: 'https://app.example.invalid' },
  ])('refuses %o', (headers) => {
    expect(() => assertSameOrigin(request(headers as Record<string, string>), APP)).toThrow(expect.objectContaining({ status: 403, code: 'cross_site_request' }));
  });
});

describe('readWrapper', () => {
  it.each(['text/plain', 'application/x-www-form-urlencoded', ''])('refuses the content type %j', async (type) => {
    await expect(readWrapper(request({ 'content-type': type }), IncompleteQuerySchema)).rejects.toMatchObject({ status: 415 });
  });

  it.each(['subject_id', 'subject_ids', 'external_subject_id', 'source_bucket', 'placement_ref', 'campaign', 'utm_source', 'utm_anything'])(
    'refuses the filter %s on every route',
    async (field) => {
      for (const [schema, body] of [[IncompleteQuerySchema, { program_id: PROGRAM }], [IncompleteExportSchema, { program_id: PROGRAM, reason: 'a valid reason' }], [IncompleteReminderSchema, REMINDER]] as const) {
        await expect(read(schema as z.ZodType, { ...body, [field]: 'x' })).rejects.toMatchObject({ status: 400, code: 'forbidden_filter' });
      }
    },
  );

  it('applies the default limit and keeps null apart from a missing source', async () => {
    await expect(read(IncompleteQuerySchema, { program_id: PROGRAM.toUpperCase() })).resolves.toEqual({ program_id: PROGRAM, limit: 50 });
    await expect(read(IncompleteQuerySchema, { program_id: PROGRAM, source_bucket_key: null })).resolves.toMatchObject({ source_bucket_key: null });
  });

  it.each([
    { program_id: 'x' }, { limit: 101 }, { limit: 0 }, { min_idle_hours: -1 }, { surprise: true },
    { source_bucket_key: '' }, { source_bucket_key: 'unattributed' }, { source_bucket_key: ' UNATTRIBUTED ' }, { source_bucket_key: 'direct' },
  ])('refuses %o', async (patch) => {
    await expect(read(IncompleteQuerySchema, { program_id: PROGRAM, ...patch })).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
  });

  it.each([undefined, 'too short', '          padded', 'ask person@example.invalid about it', 'tab\tseparated text'])('refuses the reason %j', async (reason) => {
    await expect(read(IncompleteExportSchema, { program_id: PROGRAM, reason })).rejects.toMatchObject({ status: 400, code: 'invalid_reason' });
  });

  it.each([
    { is_final_deadline: true }, { holdout_percent: 21 }, { max_recipients: 0 }, { max_recipients: 2001 }, { template_key: 'Dear reader, hello' },
    { campaign_key: 'x@example.invalid' }, { idempotency_key: 'x' }, { message: 'free text' }, { reason: 'not a field here' },
  ])('refuses the reminder %o', async (patch) => {
    await expect(read(IncompleteReminderSchema, { ...REMINDER, ...patch })).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
  });

  it('accepts a final reminder without a holdout', async () => {
    await expect(read(IncompleteReminderSchema, { ...REMINDER, is_final_deadline: true, holdout_percent: 0 })).resolves.toMatchObject({ holdout_percent: 0 });
  });
});
