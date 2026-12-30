import { createRateLimitPort } from '@waggle/auth';
import type { SealedInput } from '@waggle/contracts/domain';
import { ROLES } from '@waggle/contracts/enums';
import { createProvenanceFirewallPort } from '@waggle/governance';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EACH_TENANT, otherTenant } from '../../../../links/testing';
import { createProgram, type TestProgram } from '../../../../views/testing';
import { READ_ROLES } from '../../../_shared/access';
import type { RouteHandler } from '../../../_shared/http';
import { call, type CallOptions, createHarness, type Harness, idOf, NO_LIMIT, TENANTS } from '../../../_shared/testing';
import { createCycleSealExportHandler, type CycleSealExportDeps } from './handlers';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());
afterEach(() => vi.useRealTimers());

const firewall = createProvenanceFirewallPort();
const REASON = 'Board review of the last cycle';
const PRIVATE = { 'cache-control': 'no-store', pragma: 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };

const value = (program: TestProgram, metric_key: string, dimensions: SealedInput['dimensions'], amount: number | null): SealedInput =>
  ({ program_id: program.id, metric_key, dimensions, value: amount, provenance: 'first_party' });

/** Stores a seal as the worker does, or with a payload that the worker would never write. */
async function addSeal(program: TestProgram, content: SealedInput[] | { payload: unknown }, sealed_at = '2026-12-01T09:00:00Z') {
  const payload = Array.isArray(content) ? firewall.buildSealedRollup(content) : content.payload;
  const checksum_sha256 = Array.isArray(content) ? firewall.buildSealedRollup(content).checksum_sha256 : 'e'.repeat(64);
  await program.insert('rollup_sealed', {
    id: uuidv7(), program_id: program.id, sealed_at, checksum_sha256, provenance: 'first_party', payload_json: JSON.stringify(payload),
  });
  return checksum_sha256;
}

async function sealedProgram(options: Parameters<typeof createProgram>[1] = {}): Promise<TestProgram> {
  const program = await createProgram(harness, options);
  await addSeal(program, [value(program, 'conversions', { source: 'alpha', stage: 'ordered' }, 12)]);
  return program;
}

/** `body` is the text of the file, or the parsed error. */
function send(program: Pick<TestProgram, 'id' | 'tenant'>, options: CallOptions = {}, deps: Partial<CycleSealExportDeps> = {}, headers: Record<string, string> = {}) {
  const handler = createCycleSealExportHandler({ ...harness.deps, rateLimit: NO_LIMIT, provenanceFirewall: firewall, ...deps });
  const post: RouteHandler<{ id: string }> = async (request, context) => {
    const sent = new Headers(request.headers);
    Object.entries(headers).forEach(([name, text]) => sent.set(name, text));
    const response = await handler(new Request(request, { headers: sent }), context);
    if (!response.ok) return response;
    return new Response(JSON.stringify(await response.text()), { status: response.status, headers: response.headers });
  };
  return call(post, { caller: { tenant: program.tenant, role: 'analyst' }, id: program.id, body: { reason: REASON }, ...options });
}
const refusal = (status: number, code: string) => ({ status, body: { error: { code } } });
const linesOf = (csv: string) => csv.split('\r\n');

describe('the file', () => {
  it.each(EACH_TENANT)('of $tenant has a watermark, a column per dimension, and an empty cell for what is not known', async ({ tenant }) => {
    const program = await createProgram(harness, { tenant });
    const checksum = await addSeal(program, [
      value(program, 'conversions', { source: 'alpha', stage: 'ordered' }, 12),
      value(program, 'conversions', { source: 'beta', stage: 'ordered' }, null),
      value(program, 'cash_cents', { source: null, status: 'actual' }, 0),
      value(program, 'edge_clicks', { source: '=HYPERLINK("x")' }, 7),
    ]);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-05T10:00:00Z') });
    const { status, headers, body } = await send(program);
    expect(status).toBe(200);
    expect(Object.fromEntries(headers)).toEqual({
      ...PRIVATE, 'content-type': 'text/csv; charset=utf-8', 'x-waggle-partial': 'false',
      'content-disposition': `attachment; filename="cycle-seal-p-${program.id}-2026-12-05.csv"`,
    });
    const at = `"2026-12-01T09:00:00.000Z","${checksum}"`;
    expect(linesOf(body)).toEqual([
      `# exported_by=${idOf(tenant, 'auth.user')} exported_at=2026-12-05T10:00:00.000Z program=p-${program.id} filter=seals=all|rows=all row_count=4 reason=${REASON}`,
      '"sealed_at","checksum_sha256","metric_key","dimension_source","dimension_stage","dimension_status","value","provenance"',
      ...[
        `${at},"cash_cents","","","actual","0","first_party"`,
        `${at},"conversions","alpha","ordered","","12","first_party"`,
        `${at},"conversions","beta","ordered","","","first_party"`,
        `${at},"edge_clicks","'=HYPERLINK(""x"")","","","7","first_party"`,
      ],
      '',
    ]);
  });

  it('holds every seal, the latest first', async () => {
    const program = await sealedProgram();
    await addSeal(program, [value(program, 'edge_clicks', {}, 3)], '2026-12-03T09:00:00Z');
    expect(linesOf((await send(program)).body).slice(2, -1).map((line) => line.slice(1, 11))).toEqual(['2026-12-03', '2026-12-01']);
  });

  it('stops at 500 values, and says so', async () => {
    const program = await createProgram(harness);
    await addSeal(program, Array.from({ length: 501 }, (_, n) => value(program, 'conversions', { source: `s-${n}` }, n)));
    const { headers, body } = await send(program);
    expect(headers.get('x-waggle-partial')).toBe('true');
    expect(linesOf(body)).toHaveLength(1 + 1 + 500 + 1);
    expect(linesOf(body)[0]).toContain('filter=seals=all|rows=500/501 row_count=500');
  });

  it('leaves out a stage that has become decision-blind since, but only where the program hides such stages', async () => {
    const program = await createProgram(harness);
    await addSeal(program, [value(program, 'conversions', { stage: 'ordered' }, 12), value(program, 'conversions', { stage: 'attended' }, 34)]);
    await harness.sql(program.orgId, 'update program_stage set is_decision_blind = true where id = $1', [program.stage.attended]);
    expect((await send(program)).body).toContain('"34"');
    await harness.sql(program.orgId, 'update program set decision_blindness_enabled = true where id = $1', [program.id]);
    const { headers, body } = await send(program);
    expect(body).not.toMatch(/attended|"34"/);
    expect(body).toContain('filter=seals=all|rows=1/2 row_count=1');
    expect(headers.get('x-waggle-partial')).toBe('true');
  });
});

describe('access', () => {
  it('is for the roles that may read the program', async () => {
    const program = await sealedProgram();
    for (const role of [...ROLES, null]) {
      const { status, headers } = await send(program, { caller: { tenant: 'hive', role } });
      expect([role, status]).toEqual([role, role !== null && READ_ROLES.includes(role) ? 200 : 403]);
      expect(Object.fromEntries(headers)).toMatchObject(PRIVATE);
    }
    expect(await send(program, { caller: null })).toMatchObject(refusal(401, 'unauthorized'));
  });

  it("answers 404 for another tenant's program just as for a missing one and for one that is not sealed", async () => {
    const [foreign, open] = [await sealedProgram({ tenant: 'nonHive' }), await createProgram(harness)];
    const answers = [
      await send({ id: foreign.id, tenant: otherTenant('nonHive') }), await send({ id: uuidv7(), tenant: 'hive' }), await send({ id: 'none', tenant: 'hive' }), await send(open),
    ];
    for (const answer of answers) {
      expect(answer).toMatchObject(refusal(404, 'not_found'));
      expect(answer.body).toEqual(answers[0]?.body);
      expect(Object.fromEntries(answer.headers)).toMatchObject(PRIVATE);
    }
  });

  it('needs a sign-in of the last 900 s', async () => {
    const program = await sealedProgram();
    vi.useFakeTimers({ toFake: ['Date'] });
    const signedIn = (signedInSecondsAgo: number) => send(program, { caller: { tenant: 'hive', role: 'owner', signedInSecondsAgo } });
    expect((await signedIn(900)).status).toBe(200);
    expect(await signedIn(901)).toMatchObject(refusal(403, 'step_up_required'));
  });

  it.each<[Record<string, string>]>([
    [{ 'sec-fetch-site': 'cross-site' }], [{ origin: 'https://other.example.invalid', 'sec-fetch-site': 'same-origin' }], [{ origin: 'null' }],
  ])('is refused before the session is read when it comes from elsewhere: %o', async (headers) => {
    const requireSession = vi.fn();
    const deps = { authGuard: { ...harness.deps.authGuard, requireSession } };
    expect(await send(await sealedProgram(), {}, deps, headers)).toMatchObject(refusal(403, 'cross_site_request'));
    expect(requireSession).not.toHaveBeenCalled();
  });
});

describe('the reason', () => {
  it.each([undefined, 'too short', '          padded', 'for person@example.invalid', 'tab\tseparated text', 'x'.repeat(501), 12])('is refused as %j', async (reason) => {
    expect(await send(await sealedProgram(), { body: { reason } })).toMatchObject(refusal(400, 'invalid_reason'));
  });

  it('comes alone', async () => {
    expect(await send(await sealedProgram(), { body: { reason: REASON, program_id: uuidv7() } })).toMatchObject(refusal(400, 'invalid_request'));
  });
});

describe('what must not leave', () => {
  const TAINTED = { payload: { rows: [{ metric_key: 'clicks', dimensions: { via: 'linkedin_api' }, value: 4, provenance: 'first_party' }] } };

  it('is held back by the firewall, whatever its label says', async () => {
    const program = await createProgram(harness);
    await addSeal(program, TAINTED);
    expect(await send(program)).toMatchObject(refusal(409, 'seal_not_exportable'));
    await addSeal(program, [value(program, 'edge_clicks', {}, 3)]);
    const { status, headers, body } = await send(program);
    expect([status, headers.get('x-waggle-partial')]).toEqual([200, 'true']);
    expect(body).toContain('filter=seals=1/2|rows=all row_count=1');
    expect(body).not.toContain('linkedin');
  });

  it.each([['another shape', { totals: 4 }], ['an estimate', { rows: [{ metric_key: 'clicks', dimensions: {}, value: 4, provenance: 'estimated' }] }]])(
    'includes a part of a seal that cannot be read: %s', async (_, payload) => {
      const program = await sealedProgram();
      await addSeal(program, { payload });
      expect(await send(program)).toMatchObject(refusal(409, 'seal_unreadable'));
    },
  );

  it('includes rows that the firewall could not check', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const provenanceFirewall = { filterAiMcpRows: () => { throw new Error('synthetic failure'); } };
    expect(await send(await sealedProgram(), {}, { provenanceFirewall })).toMatchObject(refusal(500, 'internal_error'));
    log.mockRestore();
  });
});

describe('the daily quota', () => {
  it('is five files per person, and only files count', async () => {
    const [program, open] = [await sealedProgram({ tenant: 'nonHive' }), await createProgram(harness, { tenant: 'nonHive' })];
    const deps = { rateLimit: createRateLimitPort({ db: harness.db }) };
    for (let n = 0; n < 6; n += 1) expect((await send(open, {}, deps)).status).toBe(404);
    for (let n = 0; n < 5; n += 1) expect((await send(program, {}, deps)).status).toBe(200);
    const sixth = await send(program, {}, deps);
    expect(sixth).toMatchObject(refusal(429, 'export_limit_reached'));
    expect(Number(sixth.headers.get('retry-after'))).toBeGreaterThan(0);
    const buckets = await harness.sql(TENANTS.nonHive.org_id, 'select bucket_key, sum(count)::int as n from rate_limit_bucket group by 1 order by 1');
    expect(buckets).toEqual([{ bucket_key: 'cycle_seal.export:org', n: 5 }, { bucket_key: `cycle_seal.export:user:${idOf('nonHive', 'auth.user')}`, n: 5 }]);
  });

  it('is twenty files per organization', async () => {
    const consume = vi.fn(async (_org: string, key: string) => ({ allowed: !key.endsWith(':org'), retryAfterSec: 60 }));
    const program = await sealedProgram();
    expect(await send(program, {}, { rateLimit: { consume } })).toMatchObject(refusal(429, 'export_limit_reached'));
    const user = idOf('hive', 'auth.user');
    expect(consume.mock.calls).toEqual([
      [program.orgId, `cycle_seal.export:user:${user}`, 5, 86_400], [program.orgId, 'cycle_seal.export:org', 20, 86_400],
    ]);
  });
});
