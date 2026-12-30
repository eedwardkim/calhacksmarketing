import { AuditListDtoSchema } from '@waggle/contracts';
import { withTenantTx } from '@waggle/db';
import { inTenant, pgFailure } from '@waggle/db/testing/seed';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { InvalidCursorError, listAudit, recordAudit } from './audit';
import { type AuthHarness, createAuthHarness } from './testing/harness';

let h: AuthHarness;
beforeAll(async () => { h = await createAuthHarness(inject('templateDatabase')); });
afterAll(() => h?.close());

const record = (targetId: string, extra: Partial<Parameters<typeof recordAudit>[1]> = {}) =>
  withTenantTx(h.db, h.a.orgId, (trx) =>
    recordAudit(trx, { orgId: h.a.orgId, actor: { type: 'user', userId: h.a.userId }, action: 'link.retired', targetType: 'placement_ref', targetId, ...extra }));

describe('audit_log', () => {
  it('pages newest first without gaps or repeats, even within one microsecond', async () => {
    for (let i = 0; i < 5; i += 1) await record(`single-${i}`);
    // One transaction, one timestamp: only the id can order these.
    await withTenantTx(h.db, h.a.orgId, async (trx) => {
      for (let i = 0; i < 6; i += 1) await recordAudit(trx, { orgId: h.a.orgId, actor: { type: 'system' }, action: 'cycle.sealed', targetType: 'program', targetId: `batch-${i}` });
    });
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = AuditListDtoSchema.parse(await listAudit(h.db, { orgId: h.a.orgId, limit: 4, cursor }));
      expect(page.items.length).toBeLessThanOrEqual(4);
      seen.push(...page.items.map((item) => item.target_id));
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual([5, 4, 3, 2, 1, 0].map((i) => `batch-${i}`).concat([4, 3, 2, 1, 0].map((i) => `single-${i}`)));
    const filtered = await listAudit(h.db, { orgId: h.a.orgId, limit: 100, action: 'cycle.sealed' });
    expect(filtered).toMatchObject({ next_cursor: null, items: expect.objectContaining({ length: 6 }) });
  });

  it('shows a tenant only its own entries', async () => {
    expect(await listAudit(h.db, { orgId: h.b.orgId, limit: 100 })).toEqual({ items: [], next_cursor: null });
    // A cursor minted for another tenant is only a position; it opens nothing.
    const { next_cursor } = await listAudit(h.db, { orgId: h.a.orgId, limit: 1 });
    expect((await listAudit(h.db, { orgId: h.b.orgId, limit: 100, cursor: next_cursor ?? '' })).items).toEqual([]);
  });

  const cursorAt = (time: string) => Buffer.from(`${time}|${uuidv7()}`).toString('base64url');

  it.each(['', 'x', 'bm90IGEgY3Vyc29y'])('rejects the cursor %j', async (cursor) => {
    await expect(listAudit(h.db, { orgId: h.a.orgId, limit: 10, cursor })).rejects.toThrow(InvalidCursorError);
  });

  it.each([
    '2026-13-01T00:00:00', '2026-02-31T00:00:00', '2026-02-29T00:00:00', '2026-04-31T00:00:00', '2026-00-10T00:00:00', '2026-01-00T00:00:00',
    '0000-01-01T00:00:00', '2026-01-01T24:00:00', '2026-01-01T00:60:00', '2026-01-01T00:00:60',
  ])('rejects a cursor at %s, which is no point in time', async (time) => {
    await expect(listAudit(h.db, { orgId: h.a.orgId, limit: 10, cursor: cursorAt(`${time}.000000Z`) })).rejects.toThrow(InvalidCursorError);
  });

  it.each(['2028-02-29T23:59:59.999999Z', '0001-01-01T00:00:00.000000Z', '9999-12-31T23:59:59.999999Z'])('accepts a cursor at %s', async (time) => {
    await expect(listAudit(h.db, { orgId: h.a.orgId, limit: 10, cursor: cursorAt(time) })).resolves.toBeDefined();
  });

  it('refuses contact data on write and redacts it on read', async () => {
    const address = 'someone@example.invalid';
    await expect(record('x', { metadata: { nested: [{ to: address }] } })).rejects.toThrow('contact data');
    await expect(record('x', { metadata: { [address]: 1 } })).rejects.toThrow('contact data');
    await expect(record('x', { reason: `sent to ${address}` })).rejects.toThrow('contact data');
    await expect(record(address)).rejects.toThrow('contact data');
    // Another writer that bypasses recordAudit.
    await inTenant(h.migrator, h.b.orgId, () => h.migrator.query(
      `insert into audit_log (org_id, id, actor_type, action, target_type, target_id, reason, metadata_json) values ($1, $2, 'system', 'cost.superseded', 'cost_entry', $3, $3, $4)`,
      [h.b.orgId, uuidv7(), address, { count: 2, list: [address], [address]: true }]));
    const { items } = await listAudit(h.db, { orgId: h.b.orgId, limit: 10 });
    expect(JSON.stringify(items)).not.toContain('@');
    expect(items[0]).toMatchObject({ target_id: '[redacted]', reason: '[redacted]', metadata: { count: 2, list: ['[redacted]'] } });
  });

  it('is append-only for app_web', async () => {
    const web = await h.connectAsWeb();
    try {
      for (const statement of ['update audit_log set reason = null', 'delete from audit_log', 'truncate audit_log']) {
        expect((await pgFailure(inTenant(web, h.a.orgId, () => web.query(statement)))).code).toBe('42501');
      }
    } finally {
      await web.end();
    }
  });
});
