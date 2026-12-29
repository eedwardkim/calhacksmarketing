import { type Role, ROLES } from '@waggle/contracts/enums';
import type { QrRendererPort } from '@waggle/contracts/ports';
import { createQrRendererPort } from '@waggle/qr';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createLinkHandlers } from '../../links/handlers';
import { addHost, bindingsOf, EACH_TENANT, linkBody, otherTenant } from '../../links/testing';
import { call, createHarness, type Harness, idOf, type TenantName, TENANTS } from '../../programs/_shared/testing';
import { createQrHandler } from './handlers';

const qrRenderer = createQrRendererPort();
const DEFAULT_LINK = {
  hive: { file: '7K3QXMT', url: 'HTTPS://HIVE-DEMO.EXAMPLE.INVALID/7K3QXMT' },
  nonHive: { file: '4M9TZCY', url: 'HTTPS://SUMMIT-CO.EXAMPLE.INVALID/4M9TZCY' },
};

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

interface GetOptions {
  id?: string;
  query?: Record<string, string>;
  /** Null: signed in without a role. Undefined: owner. */
  role?: Role | null;
  signedIn?: boolean;
  orgId?: string;
  renderer?: QrRendererPort;
}

/** Like call() of the other routes, but it keeps the bytes of the body. */
async function getQr(tenant: TenantName, options: GetOptions = {}) {
  const { id = idOf(tenant, 'placement_ref'), query = {}, role = 'owner', signedIn = true, orgId, renderer = qrRenderer } = options;
  const headers = new Headers({ 'x-waggle-org-id': orgId ?? TENANTS[tenant].org_id });
  if (signedIn) {
    headers.set('x-test-tenant', tenant);
    headers.set('x-test-role', role ?? 'none');
  }
  const request = new Request(`https://waggle.example.invalid/api/qr/x?${new URLSearchParams(query)}`, { headers });
  const response = await createQrHandler({ ...harness.deps, qrRenderer: renderer })(request, { params: Promise.resolve({ placementRefId: id }) });
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { status: response.status, headers: response.headers, bytes, text: new TextDecoder().decode(bytes) };
}

const NOT_FOUND = JSON.stringify({
  error: { code: 'not_found', message: 'This item does not exist or is not available to you.', request_id: null },
});

async function createLink(tenant: TenantName, overrides: Record<string, unknown> = {}): Promise<{ id: string; code: string }> {
  const { status, body } = await call(createLinkHandlers(harness.deps).collection.POST, { caller: { tenant, role: 'owner' }, body: linkBody(tenant, overrides) });
  expect(status).toBe(201);
  return { id: body.id, code: body.ref_code };
}

const update = (tenant: TenantName, text: string, values: unknown[]) => harness.sql(TENANTS[tenant].org_id, text, values);

function addBinding(tenant: TenantName, link: { id: string }, hostId: string, code: string, kind: 'canonical' | 'alias') {
  return update(
    tenant,
    `insert into short_binding (id, host_id, code, code_kind, org_id, placement_ref_id, schedule_json) values ($1, $2, $3, $4, $5, $6, '{}')`,
    [uuidv7(), hostId, code, kind, TENANTS[tenant].org_id, link.id],
  );
}

/** addHost() alone makes names that are too long for a QR code. */
async function addNamedHost(tenant: TenantName, hostname: string, options?: { shared: boolean }): Promise<string> {
  const hostId = await addHost(harness, tenant, options);
  await update(tenant, 'update host set hostname = $1 where id = $2', [hostname, hostId]);
  return hostId;
}

const urlOn = (hostname: string, link: { code: string }) => `HTTPS://${hostname.toUpperCase()}/${link.code}`;
const OWN_HOST = { hive: 'hive-demo.example.invalid', nonHive: 'summit-co.example.invalid' };

describe.each(EACH_TENANT)('$tenant: the download', ({ tenant }) => {
  const { file, url } = DEFAULT_LINK[tenant];
  const COMMON = {
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; sandbox",
    'x-content-type-options': 'nosniff',
  };

  it('is an SVG with ECC Q by default and holds the canonical URL', async () => {
    const { status, headers, bytes, text } = await getQr(tenant);
    expect(status).toBe(200);
    expect(Object.fromEntries(headers)).toEqual({
      ...COMMON, 'content-type': 'image/svg+xml; charset=utf-8', 'content-disposition': `attachment; filename="qr-${file}.svg"`,
    });
    expect(text).toBe(await qrRenderer.renderSvg(url, 'Q'));
    expect(await qrRenderer.verifyDecode(bytes, 'svg', url)).toBe(true);
  });

  it.each([
    ['1024 px and ECC M for screens', { format: 'png' }, 1024, 'M'],
    ['ECC Q on request', { format: 'png', size: '1024', ecc: 'Q' }, 1024, 'Q'],
    ['2048 px and ECC Q for print', { format: 'png', size: '2048' }, 2048, 'Q'],
    ['2048 px with ECC M on request', { format: 'png', size: '2048', ecc: 'M' }, 2048, 'M'],
  ] as const)('is a PNG: %s', async (_, query, size, ecc) => {
    const { status, headers, bytes } = await getQr(tenant, { query });
    expect(status).toBe(200);
    expect(Object.fromEntries(headers)).toEqual({
      ...COMMON, 'content-type': 'image/png', 'content-disposition': `attachment; filename="qr-${file}-${size}.png"`,
    });
    expect(Buffer.from(bytes).equals(await qrRenderer.renderPng(url, ecc, size))).toBe(true);
    expect(await qrRenderer.verifyDecode(bytes, 'png', url)).toBe(true);
  });

  it('takes ECC M for an SVG and ignores a size and other parameters', async () => {
    const { status, text } = await getQr(tenant, { query: { ecc: 'M', size: '2048', org_id: TENANTS[tenant].org_id, other: 'x' } });
    expect(status).toBe(200);
    expect(text).toBe(await qrRenderer.renderSvg(url, 'M'));
  });

  it.each([
    ['format', 'gif'], ['format', 'PNG'], ['format', ''], ['size', '512'], ['size', '1024.0'], ['size', ''], ['ecc', 'H'], ['ecc', 'q'],
  ])('refuses %s=%s', async (name, value) => {
    const { status, text } = await getQr(tenant, { query: { [name]: value } });
    expect(status).toBe(400);
    expect(JSON.parse(text)).toMatchObject({ error: { code: 'invalid_request', message: `The value of ${name} is not valid.` } });
  });
});

describe('who may download a code', () => {
  const ALLOWED: Role[] = ['owner', 'admin', 'marketer', 'outreach', 'analyst'];

  it.each([...ROLES, null])('%s', async (role) => {
    const { status, text } = await getQr('nonHive', { role });
    if (role !== null && ALLOWED.includes(role)) expect(status).toBe(200);
    else expect([status, JSON.parse(text).error.code]).toEqual([403, 'forbidden']);
  });

  it('nobody without a session', async () => {
    const { status, text } = await getQr('hive', { signedIn: false });
    expect([status, JSON.parse(text).error.code]).toEqual([401, 'unauthorized']);
  });

  it('nobody outside the organization, who also cannot tell whether an id exists', async () => {
    const orgId = TENANTS.nonHive.org_id;
    const [existing, missing] = [await getQr('hive', { orgId, id: idOf('nonHive', 'placement_ref') }), await getQr('hive', { orgId, id: uuidv7() })];
    expect(existing.status).toBe(403);
    expect([missing.status, missing.text]).toEqual([403, existing.text]);
  });
});

describe.each(EACH_TENANT)('$tenant: links without a code', ({ tenant }) => {
  async function expectNotFound(id: string) {
    const { status, text, headers } = await getQr(tenant, { id });
    expect([status, text, headers.get('content-type')]).toEqual([404, NOT_FOUND, 'application/json']);
  }

  it('an id that is not a UUID, a missing one and one of another tenant look the same', async () => {
    await expectNotFound('not-a-uuid');
    await expectNotFound(uuidv7());
    await expectNotFound(idOf(otherTenant(tenant), 'placement_ref'));
  });

  it('a retired link', async () => {
    const { id } = await createLink(tenant);
    expect((await getQr(tenant, { id })).status).toBe(200);
    const { status } = await call(createLinkHandlers(harness.deps).item.DELETE, { caller: { tenant, role: 'owner' }, id });
    expect(status).toBe(204);
    await expectNotFound(id);
  });

  it('a retired link whose binding was left active', async () => {
    const { id } = await createLink(tenant);
    await update(tenant, `update placement_ref set status = 'retired', retired_at = now() where id = $1`, [id]);
    await expectNotFound(id);
  });

  it('a link whose canonical binding is retired or whose only active binding is an alias', async () => {
    const link = await createLink(tenant);
    await addBinding(tenant, link, idOf(tenant, 'host'), 'synthetic-flyer', 'alias');
    const { status, bytes } = await getQr(tenant, { id: link.id });
    expect(status).toBe(200);
    expect(await qrRenderer.verifyDecode(bytes, 'svg', urlOn(OWN_HOST[tenant], link))).toBe(true);

    await update(tenant, `update short_binding set status = 'retired' where placement_ref_id = $1 and code_kind = 'canonical'`, [link.id]);
    expect(await bindingsOf(harness, tenant, link.id)).toMatchObject([{ status: 'retired' }, { code_kind: 'alias', status: 'active' }]);
    await expectNotFound(link.id);
  });

  it.each(['retired', 'pending'])('a link on a %s host', async (hostStatus) => {
    const hostId = await addNamedHost(tenant, `${hostStatus}.${OWN_HOST[tenant]}`);
    const { id } = await createLink(tenant, { host_id: hostId });
    expect((await getQr(tenant, { id })).status).toBe(200);
    await update(tenant, 'update host set status = $1 where id = $2', [hostStatus, hostId]);
    await expectNotFound(id);
  });
});

it('a link that is only published directly has no code', async () => {
  const { id } = await createLink('hive', { published_form: 'direct', host_id: undefined, schedule_json: undefined });
  const { status, text } = await getQr('hive', { id });
  expect([status, text]).toEqual([404, NOT_FOUND]);
});

describe('which host is printed', () => {
  it('the default host of the organization, else the one that was bound first', async () => {
    const link = await createLink('nonHive');
    const sharedId = await addNamedHost('nonHive', 'go.example.invalid', { shared: true });
    await addBinding('nonHive', link, sharedId, link.code, 'canonical');
    const expectPrinted = async (hostname: string) => {
      const { bytes } = await getQr('nonHive', { id: link.id });
      expect(await qrRenderer.verifyDecode(bytes, 'svg', urlOn(hostname, link)), hostname).toBe(true);
    };
    const setDefault = (hostId: string | null) =>
      update('nonHive', 'update organization set default_host_id = $1 where id = $2', [hostId, TENANTS.nonHive.org_id]);

    await expectPrinted(OWN_HOST.nonHive);
    await setDefault(sharedId);
    await expectPrinted('go.example.invalid');
    await update('nonHive', `update host set status = 'retired' where id = $1`, [sharedId]);
    await expectPrinted(OWN_HOST.nonHive);
    await setDefault(null);
  });

  const linkOn = async (hostname: string) => createLink('hive', { host_id: await addNamedHost('hive', hostname) });

  it('51 characters fit and 52 do not', async () => {
    const hostname = 'example.invalid'.padStart(51, 'a.');
    const link = await linkOn(hostname);
    const { status, bytes } = await getQr('hive', { id: link.id });
    expect(status).toBe(200);
    expect(await qrRenderer.verifyDecode(bytes, 'svg', urlOn(hostname, link))).toBe(true);

    const refused = await getQr('hive', { id: (await linkOn('example.invalid'.padStart(52, 'b.'))).id });
    expect([refused.status, JSON.parse(refused.text).error.code]).toEqual([422, 'qr_url_too_long']);
  });

  it('a host name that no short link can have is refused', async () => {
    const { status, text } = await getQr('hive', { id: (await linkOn('single-label')).id });
    expect([status, JSON.parse(text).error.code]).toEqual([422, 'qr_url_invalid']);
    expect(text).not.toContain('single-label');
  });
});

it('answers a failing renderer with a generic error', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const renderer = { ...qrRenderer, renderSvg: () => Promise.reject(new Error('synthetic failure')) };
  const { status, text } = await getQr('hive', { renderer });
  log.mockRestore();
  expect([status, JSON.parse(text).error.code]).toEqual([500, 'internal_error']);
  expect(text).not.toContain('synthetic');
});
