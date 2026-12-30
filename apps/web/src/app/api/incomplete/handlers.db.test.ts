import { IncompleteBrowserPageDtoSchema, ReminderResponseDtoSchema } from '@waggle/contracts/dtos';
import { verifyIncompleteAssertion } from '@waggle/conversion-sdk';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { idOf } from '../programs/_shared/testing';
import { bodyOf, createIncompleteHarness, type IncompleteHarness, ORG, PROGRAM, REASON } from './testing';

const PEOPLE = 230;
let h: IncompleteHarness;
let outreach: string;
type Person = Awaited<ReturnType<IncompleteHarness['knowPerson']>>;
let one: Person;
let two: Person;
beforeAll(async () => {
  h = await createIncompleteHarness({ people: PEOPLE });
  outreach = await exporter();
  // person-1 is credited by a committed run, person-2 only has a touch, person-3 was credited to nobody.
  let three: Person;
  [one, two, three] = [await h.knowPerson(1, { touch: true }), await h.knowPerson(2, { touch: true }), await h.knowPerson(3)];
  const run = uuidv7();
  await h.sql(ORG, `insert into attribution_run (org_id, id, program_id, model_version, code_sha, window_days, ingestion_watermark, status, started_at, committed_at)
    values ($1, $2, $3, 'test', 'test', 30, now(), 'committed', now(), now())`, [ORG, run, PROGRAM]);
  await h.sql(ORG, 'update program set active_attribution_run_id = $1 where id = $2', [run, PROGRAM]);
  for (const view of ['first_touch', 'last_touch']) {
    await h.sql(ORG, `insert into attribution_credit (org_id, run_id, id, program_id, conversion_id, view, credit_kind, touch_id, source_bucket_id, placement_ref_id, credit_micros)
      values ($1, $2, $3, $4, $5, $6, 'attributed', $7, $8, $9, 1000000)`,
    [ORG, run, uuidv7(), PROGRAM, one.conversionId, view, one.touchId, idOf('hive', 'source_bucket', { key: 'campus_flyers' }), idOf('hive', 'placement_ref')]);
    await h.sql(ORG, `insert into attribution_credit (org_id, run_id, id, program_id, conversion_id, view, credit_kind, credit_micros)
      values ($1, $2, $3, $4, $5, $6, 'unattributed', 1000000)`, [ORG, run, uuidv7(), PROGRAM, three.conversionId, view]);
  }
});
afterAll(() => h?.close());
beforeEach(() => { h.outbound.length = 0; });

/** Each has an export quota of their own. */
async function exporter(): Promise<string> {
  return h.createUser({ grant: 'outreach', canExport: true });
}
const list = async (patch: object = {}) => {
  const answer = await h.call('list', outreach, bodyOf('list', patch));
  expect(answer.status, answer.text).toBe(200);
  return IncompleteBrowserPageDtoSchema.parse(answer.json);
};
const PRIVATE = { 'cache-control': 'no-store', pragma: 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };

describe('the list', () => {
  it('joins the source and drops the pseudonymous key', async () => {
    const answer = await h.call('list', outreach);
    expect(answer.status).toBe(200);
    expect(Object.fromEntries(answer.headers)).toMatchObject(PRIVATE);
    expect(answer.text).not.toMatch(/external_subject_id|identity_namespace/);
    for (const { key } of [{ key: 'person-1' }, { key: 'person-2' }]) expect(answer.text).toContain(`${key}@example.invalid`);
    const [ledger] = await h.sql<{ external_subject_id: string }>(ORG, 'select external_subject_id from subject limit 1');
    expect(answer.text).not.toContain(ledger?.external_subject_id);

    const page = IncompleteBrowserPageDtoSchema.parse(answer.json);
    expect(page.items).toHaveLength(50);
    const flyers = { source_bucket_key: 'campus_flyers', source_bucket_label: 'Campus flyers', placement_ref_code: '7K3QXMT' };
    expect(page.items.slice(0, 4)).toMatchObject([
      { email: 'person-1@example.invalid', ...flyers, attribution_label: 'Last touch', warmth_tier: 'active_early', idle_hours: 1 },
      { email: 'person-2@example.invalid', ...flyers, attribution_label: 'Latest touch, not in an attribution run yet', warmth_tier: 'active_deep' },
      { email: 'person-3@example.invalid', source_bucket_key: null, source_bucket_label: null, attribution_label: 'Unattributed' },
      { email: 'person-4@example.invalid', source_bucket_key: null, attribution_label: 'Unattributed' },
    ]);
    expect(page.items[2]).not.toHaveProperty('placement_ref_code');
  });

  it('sends the origin its own fields only, with the service token and a fresh assertion for 60 seconds', async () => {
    await list({ source_bucket_key: null, stage_key: 'started', min_idle_hours: 5, limit: 3 });
    const [call] = h.outbound;
    expect(call?.url).toBe(`${h.origin.url}/incomplete`);
    expect(JSON.parse(String(call?.init.body))).toEqual({ stage_key: 'started', min_idle_hours: 5, limit: 100 });
    expect(call?.init).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store' });
    const headers = new Headers(call?.init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${h.env.INCOMPLETE_SERVICE_TOKEN}`);

    const { assertion } = h.origin.keys;
    const token = headers.get('x-waggle-assertion') ?? '';
    const [header] = token.split('.').map((part) => Buffer.from(part, 'base64url').toString());
    expect(JSON.parse(header ?? '')).toMatchObject({ alg: 'EdDSA', kid: h.env.INCOMPLETE_ASSERTION_KID });
    const claims = verifyIncompleteAssertion(token, {
      config: h.origin.config, assertionPublicKeyB64: assertion.publicKeyB64, expectedKid: assertion.kid, now: new Date(),
    });
    expect(claims).toMatchObject({
      iss: 'waggle-web', aud: 'waggle-origin-incomplete', sub: outreach, org_id: ORG, program_key: h.origin.config.programKey, role: 'outreach',
    });
    expect((claims?.exp ?? 0) - (claims?.iat ?? 0)).toBe(60);
  });

  it('pages through everybody exactly once', async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ cursor });
      seen.push(...page.items.map((item) => item.email));
      expect(page).toMatchObject({ is_partial_scan: true, total_incomplete_estimate: PEOPLE, loaded_count: page.items.length });
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(Array.from({ length: PEOPLE }, (_, i) => `person-${i + 1}@example.invalid`));
  });

  it('never returns more than 50 people, whatever limit is allowed', async () => {
    expect((await list({ limit: 100 })).items).toHaveLength(50);
    expect((await list({ limit: 7 })).items).toHaveLength(7);
  });

  it('filters by source on the server and reports how many records it looked at', async () => {
    const page = await list({ source_bucket_key: 'campus_flyers' });
    expect(page.items.map((item) => item.email)).toEqual(['person-1@example.invalid', 'person-2@example.invalid']);
    expect(page).toMatchObject({ loaded_count: PEOPLE, next_cursor: null, is_partial_scan: false });
    expect(h.outbound).toHaveLength(3);
    expect(new Set(h.outbound.map(({ init }) => new Headers(init.headers).get('x-waggle-assertion'))).size).toBe(3);
  });

  it('pages through a filtered result exactly once, also when a page ends within a page of the origin', async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let looked = 0;
    do {
      const page = await list({ source_bucket_key: null, cursor, limit: 30 });
      seen.push(...page.items.map((item) => item.email));
      looked += page.loaded_count;
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(Array.from({ length: PEOPLE - 2 }, (_, i) => `person-${i + 3}@example.invalid`));
    expect(looked).toBe(PEOPLE);
  });

  it('no longer names a source once a person has opted out, even while the old run is still active', async () => {
    const optOut = (at: string) => h.sql(ORG, `update subject set opted_out_at = ${at} where id = any($1)`, [[one.subjectId, two.subjectId]]);
    await optOut('now()');
    try {
      const { items } = await list({ limit: 2 });
      for (const item of items) expect(item).toMatchObject({ source_bucket_key: null, source_bucket_label: null, attribution_label: 'Unattributed' });
      expect(items.some((item) => 'placement_ref_code' in item)).toBe(false);
      expect((await list({ source_bucket_key: 'campus_flyers' })).items).toEqual([]);
    } finally {
      await optOut('null');
    }
  });

  it('refuses an unknown source, an unknown stage and a made-up cursor without asking the origin', async () => {
    for (const [patch, code] of [[{ source_bucket_key: 'nobody' }, 'unknown_source_bucket'], [{ stage_key: 'nowhere' }, 'unknown_stage'], [{ cursor: 'nonsense' }, 'invalid_cursor']] as const) {
      const answer = await h.call('list', outreach, bodyOf('list', patch));
      expect(answer).toMatchObject({ status: 400, json: { error: { code } } });
    }
    expect(h.outbound).toHaveLength(0);
  });

  it('writes nothing to the database and nothing to the log', async () => {
    const counts = async () => (await h.sql<{ n: string }>(ORG, 'select (select count(*) from audit_log)::text || (select count(*) from event)::text || (select count(*) from subject)::text as n'))[0]?.n;
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) => vi.spyOn(console, name));
    const before = await counts();
    await list({ source_bucket_key: 'campus_flyers' });
    expect(await counts()).toBe(before);
    spies.forEach((spy) => { expect(spy).not.toHaveBeenCalled(); spy.mockRestore(); });
  });
});

describe('a stage that is hidden from marketing', () => {
  const setBlind = (blind: boolean) => h.sql(ORG, `update program_stage set is_decision_blind = $1 where program_id = $2 and key = 'checked_in'`, [blind, PROGRAM]);
  beforeAll(() => setBlind(true));
  afterAll(() => setBlind(false));

  it.each(['list', 'export', 'reminders'] as const)('cannot be asked for: %s', async (route) => {
    const answer = await h.call(route, await exporter(), bodyOf(route, { stage_key: 'checked_in' }));
    expect(answer).toMatchObject({ status: 400, json: { error: { code: 'unknown_stage' } } });
    expect(h.outbound).toHaveLength(0);
  });

  it('is not shown when the origin sends it anyway', async () => {
    const person = (stage_key: string, n: number) => ({
      identity_namespace: 'origin', external_subject_id: `v1_${n}`, email: `p${n}@example.invalid`, stage_key, completed_section_keys: [], total_sections: 4,
      furthest_section_label: 'x', last_active_at_hour: '2026-10-01T10:00:00Z', idle_hours: 3,
    });
    const leaking = { fetch: async () => Response.json({ items: [person('checked_in', 1), person('started', 2)], next_cursor: null, snapshot_at: '2026-10-01T12:00:00Z' }) };
    const { json } = await h.call('list', outreach, bodyOf('list'), { deps: leaking });
    expect(json).toMatchObject({ items: [{ email: 'p2@example.invalid' }], loaded_count: 2 });
  });
});

describe('an origin that misbehaves', () => {
  const answerWith = (response: () => Response | Promise<Response>) => ({ fetch: vi.fn<typeof fetch>(async () => response()) });
  const item = (await_: object = {}) => ({
    identity_namespace: 'origin', external_subject_id: 'v1_x', email: 'person-1@example.invalid', stage_key: 'started', completed_section_keys: [], total_sections: 4,
    furthest_section_label: 'x', last_active_at_hour: '2026-10-01T10:00:00Z', idle_hours: 3, ...await_,
  });
  const page = (patch: object = {}) => ({ items: [item()], next_cursor: null, snapshot_at: '2026-10-01T12:00:00Z', ...patch });

  it.each([
    ['is unreachable', () => Promise.reject(new TypeError('fetch failed')), 502, 'origin_unavailable'],
    ['fails', () => Response.json({ error: { code: 'internal_error', message: 'secret detail', request_id: null } }, { status: 500 }), 502, 'origin_error'],
    ['refuses the credentials', () => Response.json({}, { status: 401 }), 502, 'origin_error'],
    ['opened its review window first', () => Response.json({ error: { code: 'review_window_active', message: 'x', request_id: null } }, { status: 403 }), 403, 'review_window_active'],
    ['refuses the settings', () => Response.json({ error: { code: 'invalid_request', message: 'x', request_id: null } }, { status: 400 }), 400, 'origin_refused_request'],
    ['sends no JSON', () => new Response('<html>'), 502, 'invalid_origin_response'],
    ['sends a field too many', () => Response.json(page({ items: [item({ phone: '555' })] })), 502, 'invalid_origin_response'],
    ['sends more people than asked for', () => Response.json(page({ items: Array.from({ length: 101 }, () => item()) })), 502, 'invalid_origin_response'],
    ['never stops sending', () => new Response('x'.repeat(1_100_000)), 502, 'origin_unavailable'],
  ])('answers with a static error when it %s', async (_name, response, status, code) => {
    const answer = await h.call('list', outreach, bodyOf('list'), { deps: answerWith(response) });
    expect({ status: answer.status, code: answer.json.error.code }).toEqual({ status, code });
    expect(answer.text).not.toMatch(/secret detail|@/);
    expect(Object.fromEntries(answer.headers)).toMatchObject(PRIVATE);
  });

  it('looks at no more than 1,000 records, and says that it stopped', async () => {
    let calls = 0;
    const endless = { fetch: vi.fn<typeof fetch>(async () => Response.json(page({ items: Array.from({ length: 100 }, () => item()), next_cursor: `c${(calls += 1)}`, total_incomplete_estimate: 5000 }))) };
    const answer = await h.call('list', outreach, bodyOf('list', { source_bucket_key: 'campus_flyers' }), { deps: endless });
    expect(answer.json).toMatchObject({ items: [], loaded_count: 1000, total_incomplete_estimate: 5000, is_partial_scan: true, next_cursor: expect.any(String) });
    expect(endless.fetch).toHaveBeenCalledTimes(10);
  });

  it('makes no more than 10 requests, however small the pages are', async () => {
    let calls = 0;
    const slow = { fetch: vi.fn<typeof fetch>(async () => Response.json(page({ next_cursor: `c${(calls += 1)}` }))) };
    const answer = await h.call('list', outreach, bodyOf('list', { source_bucket_key: 'campus_flyers' }), { deps: slow });
    expect(answer.json).toMatchObject({ loaded_count: 10, is_partial_scan: true, next_cursor: expect.any(String) });
    expect(slow.fetch).toHaveBeenCalledTimes(10);
  });

  it.each([['repeats its cursor', [item()], 'same'], ['sends empty pages', [], 'next']])('does not loop when it %s', async (_name, items, cursor) => {
    const stuck = answerWith(() => Response.json(page({ items, next_cursor: cursor })));
    const answer = await h.call('list', outreach, bodyOf('list', { source_bucket_key: 'campus_flyers' }), { deps: stuck });
    expect(answer).toMatchObject({ status: 200, json: { is_partial_scan: true } });
    expect(stuck.fetch.mock.calls.length).toBeLessThanOrEqual(2);
  });
});

describe('the export', () => {
  it('sends a safe CSV file and records who took what and why', async () => {
    const user = await exporter();
    const answer = await h.call('export', user, bodyOf('export', { source_bucket_key: 'campus_flyers', min_idle_hours: 1 }));
    expect(answer.status, answer.text).toBe(200);
    expect(Object.fromEntries(answer.headers)).toMatchObject({ ...PRIVATE, 'content-type': 'text/csv; charset=utf-8', 'x-waggle-partial': 'false' });
    expect(answer.headers.get('content-disposition')).toMatch(/^attachment; filename="incomplete-[A-Za-z0-9._-]+\.csv"$/);
    expect(answer.text).not.toMatch(/external_subject_id|identity_namespace/);

    const [watermark = '', header, first, second, end] = answer.text.split('\r\n');
    expect(watermark).toMatch(new RegExp(
      `^# exported_by=${user} exported_at=\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z program=${h.origin.config.programKey} filter=stage=all\\|min_idle_hours=1\\|source=campus_flyers row_count=2 reason=${REASON}$`,
    ));
    expect(header).toMatch(/^"email","first_name","stage_key"/);
    expect(first).toMatch(/^"person-1@example\.invalid","Person 1","started","1","4"/);
    expect(second).toMatch(/^"person-2@example\.invalid"/);
    expect(end).toBe('');

    const [entry] = (await h.audits()).filter(({ actor_user_id: actor }) => actor === user);
    expect(entry).toMatchObject({
      action: 'incomplete.export', row_count: 2, reason: REASON, target_id: PROGRAM, metadata_json: { source: 'campus_flyers', min_idle_hours: 1, stage_key: null, partial: false },
    });
    expect(JSON.stringify(entry)).not.toContain('@');
  });

  it('neutralizes formulas that a person typed into the origin', async () => {
    const evil = { fetch: vi.fn<typeof fetch>(async () => Response.json({
      items: ['=1+1', ' \t@SUM(A1)', '\n-2', 'He said "hi"'].map((first_name, i) => ({
        identity_namespace: 'origin', external_subject_id: `v1_${i}`, email: `p${i}@example.invalid`, first_name, stage_key: 'started', completed_section_keys: [], total_sections: 4,
        furthest_section_label: '+x', last_active_at_hour: '2026-10-01T10:00:00Z', idle_hours: 3,
      })),
      next_cursor: null, snapshot_at: '2026-10-01T12:00:00Z',
    })) };
    const { text } = await h.call('export', await exporter(), bodyOf('export'), { deps: evil });
    for (const cell of [`"'=1+1"`, `"' \t@SUM(A1)"`, `"'\n-2"`, '"He said ""hi"""', `"'+x"`]) expect(text).toContain(cell);
  });

  it('stops at 500 rows and says that rows are missing', async () => {
    let n = 0;
    const many = { fetch: vi.fn<typeof fetch>(async () => Response.json({
      items: Array.from({ length: 100 }, () => ({
        identity_namespace: 'origin', external_subject_id: `v1_${(n += 1)}`, email: `p${n}@example.invalid`, stage_key: 'started', completed_section_keys: [], total_sections: 4,
        furthest_section_label: 'x', last_active_at_hour: '2026-10-01T10:00:00Z', idle_hours: 3,
      })),
      next_cursor: `c${n}`, snapshot_at: '2026-10-01T12:00:00Z',
    })) };
    const answer = await h.call('export', await exporter(), bodyOf('export'), { deps: many });
    expect(answer.text.split('\r\n')).toHaveLength(503); // watermark, header, 500 rows, final line break
    expect(answer.headers.get('x-waggle-partial')).toBe('true');
    expect(many.fetch).toHaveBeenCalledTimes(5);
  });

  it('refuses a missing, short or personal reason before anything else happens', async () => {
    for (const reason of [undefined, 'short', 'about person-1@example.invalid']) {
      expect(await h.call('export', outreach, bodyOf('export', { reason }))).toMatchObject({ status: 400, json: { error: { code: 'invalid_reason' } } });
    }
    expect(h.outbound).toHaveLength(0);
  });

  it('allows 5 exports a day per person and 20 per organization, and sends nothing when it cannot be recorded', async () => {
    await h.sql(ORG, `delete from rate_limit_bucket where bucket_key like 'incomplete.export:%'`);
    const failing = { fetch: vi.fn<typeof fetch>(async () => Response.json({ items: [], next_cursor: null, snapshot_at: '2026-10-01T12:00:00Z' })) };
    const statuses = async (user: string, times: number) => {
      const result: number[] = [];
      for (let i = 0; i < times; i += 1) result.push((await h.call('export', user, bodyOf('export'), { deps: failing })).status);
      return result;
    };
    expect(await statuses(await exporter(), 7)).toEqual([200, 200, 200, 200, 200, 429, 429]);
    for (let i = 0; i < 3; i += 1) expect(await statuses(await exporter(), 5)).toEqual([200, 200, 200, 200, 200]);
    const last = await h.call('export', await exporter(), bodyOf('export'), { deps: failing });
    expect(last).toMatchObject({ status: 429, json: { error: { code: 'export_limit_reached' } } });
    expect(Number(last.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(failing.fetch).toHaveBeenCalledTimes(20);
  });
});

describe('reminders', () => {
  it('previews, then sends once per idempotency key, and records both', async () => {
    const user = await exporter();
    const preview = await h.call('reminders', user, bodyOf('reminders', { min_idle_hours: 48, holdout_percent: 20 }));
    expect(ReminderResponseDtoSchema.parse(preview.json)).toMatchObject({ dry_run: true, status: 'preview' });
    expect(Object.fromEntries(preview.headers)).toMatchObject(PRIVATE);
    const { counts } = preview.json;
    expect(counts.eligible).toBe(counts.holdout_assigned + counts.queued_for_send);

    const body = bodyOf('reminders', { dry_run: false, min_idle_hours: 48, holdout_percent: 20 });
    const [first, retry] = [await h.call('reminders', user, body), await h.call('reminders', user, body)];
    expect(first.json).toMatchObject({ dry_run: false, status: 'completed' });
    expect(retry.json).toEqual(first.json);

    expect(JSON.parse(String(h.outbound[0]?.init.body))).not.toHaveProperty('program_id');
    expect(h.outbound[0]?.url).toBe(`${h.origin.url}/incomplete/reminders`);
    const entries = (await h.audits()).filter(({ actor_user_id: actor }) => actor === user);
    expect(entries.map(({ metadata_json: m }) => [m.status, m.dry_run])).toEqual([
      ['preview', true], ['requested', false], ['completed', false], ['requested', false], ['completed', false],
    ]);
    expect(entries[2]).toMatchObject({
      action: 'incomplete.reminder', row_count: first.json.counts.queued_for_send,
      metadata_json: { run_id: first.json.run_id, template_key: 'finish_form', stage_key: null, min_idle_hours: 48 },
    });
  });

  it('records a run whose result is unknown, because the origin may have sent it', async () => {
    const user = await exporter();
    let recordedBefore = 0;
    const lost = { fetch: vi.fn<typeof fetch>(async () => {
      recordedBefore = (await h.audits()).filter(({ actor_user_id: actor }) => actor === user).length;
      throw new TypeError('timeout');
    }) };
    expect(await h.call('reminders', user, bodyOf('reminders', { dry_run: false }), { deps: lost })).toMatchObject({ status: 502 });
    expect(recordedBefore).toBe(1); // no message leaves without an entry
    const entry = (await h.audits()).filter(({ actor_user_id: actor }) => actor === user).at(-1);
    expect(entry).toMatchObject({ action: 'incomplete.reminder', row_count: null, metadata_json: { status: 'unconfirmed', run_id: null, dry_run: false } });
  });

  it('does not show the answer to another request', async () => {
    const other = { fetch: vi.fn<typeof fetch>(async () => Response.json({
      run_id: uuidv7(), idempotency_key: uuidv7(), dry_run: true, status: 'preview', reason_code: null,
      counts: { eligible: 1, skipped_cooldown: 0, skipped_cap: 0, skipped_opted_out: 0, skipped_terminal: 0, holdout_assigned: 0, queued_for_send: 1 },
    })) };
    expect(await h.call('reminders', outreach, bodyOf('reminders'), { deps: other })).toMatchObject({ status: 502, json: { error: { code: 'invalid_origin_response' } } });
  });
});

describe('people the active run does not cover yet', () => {
  it('get their source by the rules of a run', async () => {
    const relay = { touch_type: 'relay', click_origin: 'none' };
    await h.knowPerson(201, { touch: { ...relay, parent_placement_ref_id: idOf('hive', 'placement_ref') } });
    await h.knowPerson(202, { touch: relay });
    await h.knowPerson(203, {
      touch: { touch_type: 'utm_only', placement_ref_id: null, ref_integrity: 'utm_only', click_origin: 'none', utm_json: { source: 'flyer', medium: 'print' } },
    });
    await h.knowPerson(204, { touch: { is_nurture: true } });

    const people = new Map<string, unknown>();
    for (let cursor: string | null | undefined; cursor !== null; ) {
      const page = await list(cursor ? { cursor } : {});
      page.items.forEach(({ email, source_bucket_key, attribution_label }) => people.set(email, [source_bucket_key, attribution_label]));
      cursor = page.next_cursor;
    }
    expect([201, 202, 203, 204].map((n) => people.get(`person-${n}@example.invalid`))).toEqual([
      ['campus_flyers', 'Latest touch, not in an attribution run yet'], [null, 'Site origin unknown'], [null, 'Unregistered link'], [null, 'Unattributed'],
    ]);
  });
});
