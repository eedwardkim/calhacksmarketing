import { createAuthGuardPort } from '@waggle/auth';
import { type AuthHarness, createAuthHarness } from '@waggle/auth/testing/harness';
import { createTestSession } from '@waggle/auth/testing/session';
import { generateRef7 } from '@waggle/contracts/ref-codec';
import { inTenant, type SeededTenant } from '@waggle/db/testing/seed';
import { createQrRendererPort } from '@waggle/qr';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createQrHandler } from './handlers';

// The route with the real session check and the real guard, on a pool of one connection: a transaction
// inside another one would hang the test.

const qrRenderer = createQrRendererPort();
const FORBIDDEN = { error: { code: 'forbidden', message: 'You do not have access to this.', request_id: null } };

let h: AuthHarness;
let url: string;
beforeAll(async () => {
  h = await createAuthHarness(inject('templateDatabase'));
  url = await addShortLink(h.a);
});
afterAll(() => h?.close());

/** The harness seeds a direct placement, and its code has no valid check character. */
async function addShortLink({ orgId, placementId }: SeededTenant): Promise<string> {
  const [hostId, code] = [uuidv7(), generateRef7()];
  await inTenant(h.migrator, orgId, async () => {
    await h.migrator.query('update placement_ref set ref_code = $1 where id = $2', [code, placementId]);
    await h.migrator.query(`insert into host (id, org_id, hostname, is_shared, status) values ($1, $2, 'go.example.invalid', false, 'active')`, [hostId, orgId]);
    await h.migrator.query(
      `insert into short_binding (id, host_id, code, code_kind, org_id, placement_ref_id, schedule_json) values ($1, $2, $3, 'canonical', $4, $5, '{}')`,
      [uuidv7(), hostId, code, orgId, placementId]);
  });
  return `HTTPS://GO.EXAMPLE.INVALID/${code}`;
}

async function getQr(userId: string | null, { orgId, id = h.a.placementId }: { orgId?: string; id?: string } = {}) {
  const headers = new Headers();
  if (userId !== null) headers.set('cookie', await createTestSession(h, userId));
  if (orgId !== undefined) headers.set('x-waggle-org-id', orgId);
  const handler = createQrHandler({ db: h.db, authGuard: createAuthGuardPort(h), qrRenderer });
  const response = await handler(new Request('https://app.example.invalid/api/qr/x', { headers }), { params: Promise.resolve({ placementRefId: id }) });
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { status: response.status, bytes, json: () => JSON.parse(new TextDecoder().decode(bytes)) as unknown };
}

/** Everything a refused request could have written, in both tenants. */
async function writtenRows(): Promise<number[]> {
  const counts: number[] = [];
  for (const { orgId } of [h.a, h.b]) {
    for (const table of ['audit_log', 'rate_limit_bucket']) {
      const { rows } = await inTenant(h.migrator, orgId, () => h.migrator.query<{ n: number }>(`select count(*)::int as n from ${table}`));
      counts.push(rows[0]?.n ?? -1);
    }
  }
  return counts;
}

describe('GET /api/qr/[placementRefId] with the real guard', () => {
  it('serves someone who only holds a role on the program, if they name the organization', async () => {
    const userId = await h.createUser();
    await h.setRoles(h.a, userId, { grant: 'marketer' });
    const { status, bytes } = await getQr(userId, { orgId: h.a.orgId });
    expect(status).toBe(200);
    expect(await qrRenderer.verifyDecode(bytes, 'svg', url)).toBe(true);

    const unnamed = await getQr(userId);
    expect(unnamed.status).toBe(403);
    expect(unnamed.json()).toMatchObject({ error: { code: 'forbidden' } });
  });

  it('finds the only membership of a member, and serves requests that overlap', async () => {
    const userId = await h.createUser();
    await h.setRoles(h.a, userId, { member: 'analyst' });
    const responses = await Promise.all([getQr(userId), getQr(userId), getQr(userId, { orgId: h.a.orgId })]);
    expect(responses.map(({ status }) => status)).toEqual([200, 200, 200]);
  });

  it('answers an outsider the same for every id, and writes nothing', async () => {
    const outsider = await h.createUser();
    await h.setRoles(h.b, outsider, { member: 'owner' });
    const before = await writtenRows();
    for (const id of [h.a.placementId, h.b.placementId, uuidv7()]) {
      const refused = await getQr(outsider, { orgId: h.a.orgId, id });
      expect(refused.status).toBe(403);
      expect(refused.json()).toEqual(FORBIDDEN);
    }
    expect((await getQr(null, { orgId: h.a.orgId })).status).toBe(401);
    expect(await writtenRows()).toEqual(before);
    expect(before).toEqual([0, 0, 0, 0]);
  });

  it('refuses a role that may not read links', async () => {
    const userId = await h.createUser();
    await h.setRoles(h.a, userId, { member: 'reviewer' });
    const { status, json } = await getQr(userId);
    expect([status, json()]).toEqual([403, FORBIDDEN]);
  });

  it('refuses everyone while the organization is suspended', async () => {
    const userId = await h.createUser();
    await h.setRoles(h.a, userId, { member: 'owner' });
    expect((await getQr(userId, { orgId: h.a.orgId })).status).toBe(200);
    const setStatus = (status: string) =>
      inTenant(h.migrator, h.a.orgId, () => h.migrator.query('update organization set status = $1 where id = $2', [status, h.a.orgId]));
    await setStatus('suspended');
    try {
      const { status, json } = await getQr(userId, { orgId: h.a.orgId });
      expect([status, json()]).toEqual([403, FORBIDDEN]);
    } finally {
      await setStatus('active');
    }
  });
});
