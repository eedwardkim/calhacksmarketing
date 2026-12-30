import type { Database } from '@waggle/db';
import type { Kysely } from 'kysely';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { orgRoute, type OrgRouteDeps, readJson, respond } from './org-request';
import { send, type SendOptions } from './route-harness';

const ORG = '01940000-0000-7000-8000-000000000001';
const deps: OrgRouteDeps = {
  db: {} as Kysely<Database>,
  authGuard: {
    requireSession: async () => ({ userId: ORG, authTimeUnix: 0 }),
    requireRole: async () => undefined,
    assertOutreachAllowed: async () => undefined,
    assertStepUp: () => undefined,
  },
  rateLimit: { consume: async () => ({ allowed: true, retryAfterSec: 0 }) },
  appOrigin: 'https://app.example.invalid',
};
const handler = vi.fn(async ({ req }: { req: Request }) => respond(z.strictObject({ n: z.number() }), await readJson(req, z.strictObject({ n: z.number() }))));
const route = orgRoute(() => deps, handler);
const post = (options: SendOptions<Record<string, never>>) => send(route, { query: { org_id: ORG }, body: { n: 1 }, ...options });

describe('orgRoute', () => {
  it('accepts requests from the app itself and from clients that send no origin', async () => {
    expect((await post({})).status).toBe(200);
    expect((await post({ headers: { origin: deps.appOrigin } })).status).toBe(200);
    expect((await post({ headers: { origin: deps.appOrigin, 'sec-fetch-site': 'same-origin' } })).status).toBe(200);
  });

  it.each([
    [{ origin: 'https://other.example.invalid' }], [{ origin: 'null' }], [{ 'sec-fetch-site': 'cross-site' }],
    [{ 'sec-fetch-site': 'same-site', origin: deps.appOrigin }], [{ 'sec-fetch-site': 'same-origin', origin: 'http://127.0.0.1:3001' }],
  ])('refuses a write from elsewhere before anything else runs: %j', async (headers) => {
    handler.mockClear();
    expect(await post({ headers })).toMatchObject({ status: 403, body: { error: { code: 'cross_site_request' } } });
    expect(handler).not.toHaveBeenCalled();
  });

  it('answers malformed bodies with a static message that never repeats the input', async () => {
    const secret = 'do-not-repeat-me';
    const replies = [
      await post({ body: `{"n": "${secret}` }),
      await post({ body: { n: 1, [secret]: true } }),
      await post({ body: { n: 1 }, headers: { 'content-type': 'text/plain' } }),
      await post({ body: JSON.stringify({ n: 1, pad: 'x'.repeat(70_000) }) }),
    ];
    expect(replies.map((reply) => reply.status)).toEqual([400, 422, 415, 413]);
    expect(JSON.stringify(replies.map((reply) => reply.body))).not.toContain(secret);
  });
});
