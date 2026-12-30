import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ApiClientError, createApiClient } from './client';

const ORG = '01940000-0000-7000-8000-000000000001';
const answer = (body: unknown, init: ResponseInit = {}) => vi.fn<typeof fetch>(async () => Response.json(body, init));

describe('createApiClient', () => {
  it('names the organization in the query and in the header of every call', async () => {
    const send = answer({ ok: true });
    await createApiClient(ORG, send).call('GET', '/api/tags', { query: { program_id: 'p', cursor: null, action: '' } });
    const [url, init] = send.mock.calls[0] ?? [];
    expect(url).toBe(`/api/tags?program_id=p&org_id=${ORG}`);
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store', body: undefined, headers: { 'x-waggle-org-id': ORG } });
  });

  it('never lets a caller replace the organization', () => {
    expect(createApiClient(ORG).url('/x', { org_id: 'other' })).toBe(`/x?org_id=${ORG}`);
  });

  it('sends JSON and returns undefined for an empty answer', async () => {
    const send = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    await expect(createApiClient(ORG, send).call('DELETE', '/api/tags/1', { body: { a: 1 } })).resolves.toBeUndefined();
    expect(send.mock.calls[0]?.[1]).toMatchObject({ body: '{"a":1}', headers: { 'content-type': 'application/json' } });
  });

  it('turns the error contract into an error with the copy of the server', async () => {
    const send = answer({ error: { code: 'step_up_required', message: 'Sign in again.', request_id: null } }, { status: 403, headers: { 'retry-after': '7' } });
    const failure = await createApiClient(ORG, send).call('POST', '/x').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiClientError);
    expect(failure).toMatchObject({ status: 403, code: 'step_up_required', message: 'Sign in again.', retryAfterSec: 7 });
  });

  it('reports a missing answer, a foreign error page and an answer outside the contract', async () => {
    const offline = vi.fn<typeof fetch>(async () => Promise.reject(new TypeError('x')));
    await expect(createApiClient(ORG, offline).call('GET', '/x')).rejects.toMatchObject({ status: 0, code: 'network_error' });
    const html = vi.fn<typeof fetch>(async () => new Response('<html>', { status: 502 }));
    await expect(createApiClient(ORG, html).call('GET', '/x')).rejects.toMatchObject({ status: 502, code: 'unexpected_answer' });
    await expect(createApiClient(ORG, answer({ a: 1 })).call('GET', '/x', { schema: z.strictObject({ b: z.string() }) })).rejects.toMatchObject({ code: 'unexpected_answer' });
  });
});
