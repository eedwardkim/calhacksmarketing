import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  ALL_CAPABILITIES, bind, createIngestHarness, golden, type IngestHarness, loadTenant, mintRef, NOON, subjectId, vector, VECTORS,
} from './testing/harness';

const demo = loadTenant('org_hive_demo');
const other = loadTenant('org_non_hive');
let h: IngestHarness;

beforeAll(async () => {
  h = await createIngestHarness(inject('templateDatabase'), [demo, other]);
  await h.setManifest(demo, ALL_CAPABILITIES);
  await h.setManifest(other, ALL_CAPABILITIES);
});
afterAll(() => h.close());

const touchesOf = (subject: number, orgId = demo.orgId) =>
  h.sql(orgId, `select t.* from touch t join subject s on s.org_id = t.org_id and s.id = t.subject_id where s.external_subject_id = $1 order by t.id`, [subjectId(subject)]);
const rollup = async (counter: string, orgId = demo.orgId) =>
  h.sql(orgId, `select click_origin, provenance, placement_ref_id, ${counter}::int as n from rollup_daily where ${counter} > 0 order by click_origin`);

describe('copied links', () => {
  it('gives the click to the first subject and marks later ones as shared (GF-08)', async () => {
    const fixture = golden<{ click_id: string; binds: { subject: number; expected: string }[] }>('gf-08');
    const ref = mintRef(h.env, demo, { clickId: fixture.click_id });
    const outcomes: string[] = [];
    for (const { subject } of fixture.binds) {
      const before = await touchesOf(subject);
      const [reason] = await h.reasons(demo, [bind(subject, ref)]);
      const after = await touchesOf(subject);
      outcomes.push(after.length > before.length ? String(after.at(-1)?.touch_class) : reason === 'duplicate_event' ? 'duplicate' : 'unexpected');
    }
    expect(outcomes).toEqual(fixture.binds.map((entry) => entry.expected));
    expect(await rollup('shared_touches')).toEqual([{ click_origin: 'none', provenance: 'first_party', placement_ref_id: demo.placementId, n: 1 }]);
  });

  it('never trusts the touch_class of the client', async () => {
    const ref = mintRef(h.env, demo);
    expect(await h.reasons(demo, [bind(100, ref, { touch_class: 'shared' }), bind(101, ref, { touch_class: 'click' })])).toEqual(['ok', 'ok']);
    expect((await touchesOf(100))[0]?.touch_class).toBe('click');
    expect((await touchesOf(101))[0]?.touch_class).toBe('shared');
  });

  it('has exactly one click when many subjects bind the same link at once', async () => {
    const ref = mintRef(h.env, demo);
    const db = h.connect(6);
    const reasons = await Promise.all(Array.from({ length: 12 }, (_, i) => h.reasons(demo, [bind(200 + i, ref)], { db })));
    expect(reasons.flat()).toEqual(Array.from({ length: 12 }, () => 'ok'));
    const classes = await h.sql(demo.orgId, `select t.touch_class, count(*)::int as n from touch t join subject s on s.org_id = t.org_id and s.id = t.subject_id
      where s.external_subject_id = any($1) group by 1 order by 1`, [Array.from({ length: 12 }, (_, i) => subjectId(200 + i))]);
    expect(classes).toEqual([{ touch_class: 'click', n: 1 }, { touch_class: 'shared', n: 11 }]);
  });

  it('stores one touch when the same subject sends the same click concurrently', async () => {
    const ref = mintRef(h.env, demo);
    const db = h.connect(4);
    const reasons = await Promise.all(Array.from({ length: 4 }, () => h.reasons(demo, [bind(220, ref)], { db })));
    expect(reasons.flat().sort()).toEqual(['duplicate_event', 'duplicate_event', 'duplicate_event', 'ok']);
    expect(await touchesOf(220)).toHaveLength(1);
  });
});

describe('ref integrity and precedence', () => {
  it('derives origin, integrity, click id and link version from the ref and not from the client', async () => {
    expect(await h.reasons(demo, [
      bind(10, vector('V3_ORIGIN'), { ref_integrity: 'registry_bare', registry_status: 'unverified' }),
      bind(11, demo.refCode.toLowerCase(), { ref_integrity: 'signed_click', click_id: VECTORS.click_id }),
    ])).toEqual(['ok', 'ok']);
    expect(await touchesOf(10)).toMatchObject([{
      ref_integrity: 'origin_signed', click_origin: 'origin_arrival', click_id: VECTORS.click_id, registry_status: 'verified',
      placement_ref_id: demo.placementId, link_version_id: demo.linkVersionId, touch_type: 'click',
    }]);
    // Nothing signs the click id next to a bare ref, so it cannot claim one.
    expect(await touchesOf(11)).toMatchObject([{ ref_integrity: 'registry_bare', click_origin: 'none', click_id: null, touch_class: 'click' }]);
  });

  it('rejects refs that do not verify, each with its own reason', async () => {
    const signed = mintRef(h.env, demo);
    const foreignKeys = mintRef(h.env, { ...other, refCode: demo.refCode });
    const cases: [string, Record<string, unknown>, string][] = [
      ['not-a-ref', {}, 'invalid_ref_format'],
      [`${signed.slice(0, -1)}${signed.endsWith('0') ? 'G' : '0'}`, {}, 'invalid_ref_sig'],
      [foreignKeys, {}, 'invalid_ref_sig'],
      [mintRef(h.env, demo, { at: '2026-08-01T00:00:00Z' }), {}, 'expired_ref'],
      [mintRef(h.env, demo, { at: '2026-10-01T13:00:00Z' }), {}, 'future_timestamp'],
      [vector('V1_EDGE'), { click_id: '0a0b0c0d0e0f' }, 'invalid_schema'],
      [signed, { arrived_at: '2026-10-01T12:06:00Z' }, 'invalid_timestamp'],
    ];
    expect(await h.reasons(demo, cases.map(([ref, over], i) => bind(300 + i, ref, over)))).toEqual(cases.map(([, , reason]) => reason));
    expect(await h.sql(demo.orgId, `select 1 from subject where external_subject_id = any($1)`, [cases.map((_, i) => subjectId(300 + i))])).toEqual([]);
  });

  it('refuses the reserved asymmetric version before looking at the signature', async () => {
    const [ref7, sig] = vector('V1_EDGE').split('.') as [string, string];
    // First character 4 instead of 2: version nibble 0x2.
    expect(await h.reasons(demo, [bind(310, `${ref7}.4${sig.slice(1)}`)])).toEqual(['unsupported_ref_version']);
  });

  it('accepts a key only inside its validity', async () => {
    const ring = h.env.CLICK_REF_EDGE_KEYS_JSON[demo.orgId]!;
    const entry = ring.keys[String(ring.active_kid)]!;
    const withKey = (change: Partial<typeof entry>) => ({
      ...h.env, CLICK_REF_EDGE_KEYS_JSON: { [demo.orgId]: { ...ring, keys: { [String(ring.active_kid)]: { ...entry, ...change } } } },
    });
    const ref = mintRef(h.env, demo);
    expect(await h.reasons(demo, [bind(320, ref)], { env: withKey({ verify_until: '2026-10-01T11:59:59Z' }) })).toEqual(['invalid_ref_sig']);
    expect(await h.reasons(demo, [bind(320, ref)], { env: withKey({ valid_from: '2026-10-02T00:00:00Z' }) })).toEqual(['invalid_ref_sig']);
    expect(await h.reasons(demo, [bind(320, ref)], { env: withKey({ verify_until: '2026-10-01T12:00:00Z' }) })).toEqual(['ok']);
  });

  it('lets the placement and not the signed bit decide about nurture (GF-06)', async () => {
    expect(await h.reasons(demo, [bind(12, vector('V2_NURTURE'), { is_nurture: true })])).toEqual(['ok']);
    expect(await touchesOf(12)).toMatchObject([{ is_nurture: false }]);
    expect(await h.reasons(other, [bind(12, other.refCode, { is_nurture: false })])).toEqual(['ok']);
    expect(await touchesOf(12, other.orgId)).toMatchObject([{ is_nurture: true }]);
  });

  it('keeps an unknown ref as an unverified touch without a click id', async () => {
    const unknown = other.refCode;
    expect(await h.reasons(demo, [bind(13, unknown), bind(14, mintRef(h.env, demo, { ref7: unknown }))])).toEqual(['ok', 'ok']);
    for (const subject of [13, 14]) {
      expect(await touchesOf(subject)).toMatchObject([{ placement_ref_id: null, click_id: null, link_version_id: null, registry_status: 'unverified' }]);
    }
  });

  it('refuses bare refs when the program is in strict mode', async () => {
    await h.sql(demo.orgId, 'update program set allow_bare_fallback = false where id = $1', [demo.programId]);
    try {
      const signed = mintRef(h.env, demo);
      expect(await h.reasons(demo, [bind(15, demo.refCode), bind(15, signed)])).toEqual(['bare_ref_disabled', 'ok']);
    } finally {
      await h.sql(demo.orgId, 'update program set allow_bare_fallback = true where id = $1', [demo.programId]);
    }
  });
});

describe('retirement is retroactive (GF-09)', () => {
  const fixture = golden<{ retired_at: string; cases: { ref_integrity: string; minted_at: string | null; arrived_at: string; expected: string }[] }>('gf-09');

  it('compares the mint time of signed refs and the arrival of bare ones', async () => {
    await h.sql(demo.orgId, `update placement_ref set status = 'retired', retired_at = $2 where id = $1`, [demo.placementId, fixture.retired_at]);
    try {
      const events = fixture.cases.map((entry, i) => ({
        ...bind(400 + i, entry.minted_at === null ? demo.refCode : mintRef(h.env, demo, { at: entry.minted_at }), { arrived_at: entry.arrived_at }),
        occurred_at: '2026-10-03T00:00:00Z',
      }));
      expect(await h.reasons(demo, events)).toEqual(fixture.cases.map((entry) => entry.expected));
    } finally {
      await h.sql(demo.orgId, `update placement_ref set status = 'active', retired_at = null where id = $1`, [demo.placementId]);
    }
  });
});

describe('link versions', () => {
  it('takes the version in force at mint time or arrival, whatever effective_to says', async () => {
    const second = '01940000-0000-7000-8012-0000000000f2';
    const third = '01940000-0000-7000-8012-0000000000f3';
    const insert = (id: string, version: number, from: string) =>
      h.sql(demo.orgId, `insert into link_version (org_id, id, placement_ref_id, version, destination_url, source_bucket_id, effective_from)
        values ($1, $2, $3, $4, 'https://origin.example.invalid/later', $5, $6)`, [demo.orgId, id, demo.placementId, version, demo.bucketId, from]);
    await insert(second, 2, '2026-10-05T00:00:00Z');
    await insert(third, 3, '2026-10-05T00:00:00Z');
    const late = { arrived_at: '2026-10-06T00:00:00Z' };
    const events = [
      bind(500, mintRef(h.env, demo, { at: '2026-10-04T23:59:59Z' }), late),
      bind(501, mintRef(h.env, demo, { at: '2026-10-05T00:00:00Z' }), late),
      bind(502, demo.refCode, { arrived_at: '2026-10-04T23:59:59.999999Z' }),
      bind(503, demo.refCode, late),
      bind(504, demo.refCode, { arrived_at: '2026-08-31T23:59:59Z' }),
    ].map((event) => ({ ...event, occurred_at: '2026-10-06T00:00:00Z' }));
    expect(await h.reasons(demo, events)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
    const versions = [];
    for (const subject of [500, 501, 502, 503, 504]) versions.push((await touchesOf(subject))[0]?.link_version_id);
    // Two versions that start together: the higher number wins. Before the first one there is none.
    expect(versions).toEqual([demo.linkVersionId, third, demo.linkVersionId, third, null]);
  });
});

describe('via relay (GF-05)', () => {
  const button = () => mintRef(h.env, other, { ref7: other.text('placement_ref', 'ref_code', 1) });
  const buttonId = other.text('placement_ref', 'id', 1);

  it('stores the button as the touch and the parent as the origin of the credit', async () => {
    const parent = mintRef(h.env, other, { isNurture: true });
    expect(await h.reasons(other, [bind(600, button(), { via: parent })])).toEqual(['ok']);
    expect(await touchesOf(600, other.orgId)).toMatchObject([{
      touch_type: 'relay', placement_ref_id: buttonId, link_version_id: other.text('link_version', 'id', 1),
      parent_placement_ref_id: other.placementId, parent_link_version_id: other.linkVersionId,
      ref_integrity: 'signed_click', mixed_integrity: false, is_nurture: true,
    }]);
  });

  it('takes integrity and nurture from the parent and flags the mix', async () => {
    expect(await h.reasons(other, [bind(601, button(), { via: other.refCode.toLowerCase() })])).toEqual(['ok']);
    expect(await touchesOf(601, other.orgId)).toMatchObject([{ ref_integrity: 'registry_bare', mixed_integrity: true, is_nurture: true, parent_placement_ref_id: other.placementId }]);
  });

  it('is a relay of unknown origin when the parent is unusable', async () => {
    const self = other.text('placement_ref', 'ref_code', 1);
    const vias = [
      self, mintRef(h.env, other, { ref7: self }), // a self-relay, even with a different signature
      'person%40example.invalid', demo.refCode, mintRef(h.env, demo), mintRef(h.env, other, { at: '2026-07-01T00:00:00Z' }),
    ];
    expect(await h.reasons(other, vias.map((via, i) => bind(610 + i, button(), { via })))).toEqual(vias.map(() => 'ok'));
    for (const i of vias.keys()) {
      expect(await touchesOf(610 + i, other.orgId)).toMatchObject([{
        touch_type: 'relay', placement_ref_id: buttonId, parent_placement_ref_id: null, parent_link_version_id: null, mixed_integrity: false, is_nurture: false,
      }]);
    }
    const stored = await h.sql(other.orgId, `select payload_json::text as text from event where event_type = 'touch.bound'`);
    expect(stored.some((row) => String(row.text).includes('person'))).toBe(false);
  });

  it('refuses a bare parent in strict mode', async () => {
    await h.sql(other.orgId, 'update program set allow_bare_fallback = false where id = $1', [other.programId]);
    try {
      expect(await h.reasons(other, [bind(620, button(), { via: other.refCode })])).toEqual(['ok']);
      expect(await touchesOf(620, other.orgId)).toMatchObject([{ touch_type: 'relay', parent_placement_ref_id: null }]);
    } finally {
      await h.sql(other.orgId, 'update program set allow_bare_fallback = true where id = $1', [other.programId]);
    }
  });
});

describe('touch types and referrers', () => {
  it('prefers via over a referrer and ignores a self-referral', async () => {
    const referrer = { referrer_subject_id: subjectId(710) };
    expect(await h.reasons(demo, [
      bind(700, mintRef(h.env, demo), referrer),
      bind(701, mintRef(h.env, demo), { ...referrer, via: 'garbage' }),
      bind(702, mintRef(h.env, demo), { referrer_subject_id: subjectId(702) }),
    ])).toEqual(['ok', 'ok', 'ok']);
    const types = [];
    for (const subject of [700, 701, 702]) types.push((await touchesOf(subject))[0]?.touch_type);
    expect(types).toEqual(['referral', 'relay', 'click']);
    // The referrer is known by name only: it is created so that its own events can join it later.
    const links = await h.sql(demo.orgId, `select s.external_subject_id as id, r.external_subject_id as referrer from subject s left join subject r on r.org_id = s.org_id and r.id = s.referrer_subject_id
      where s.external_subject_id = any($1) order by 1`, [[700, 701, 702, 710].map(subjectId)]);
    expect(links.map((row) => row.referrer)).toEqual([subjectId(710), subjectId(710), null, null]);
    const stored = await h.sql(demo.orgId, `select payload_json::text as text from event where event_type = 'touch.bound'`);
    expect(stored.every((row) => !String(row.text).includes('v1_') && !String(row.text).includes('subject'))).toBe(true);
  });
});

describe('UTM-only touches (GF-04)', () => {
  const utm = { source: 'Launch-List', medium: ' Email ' };
  const promote = (from: string) =>
    h.sql(demo.orgId, `insert into utm_match_rule (org_id, id, program_id, utm_source, utm_medium, placement_ref_id, effective_from, created_by)
      values ($1, gen_random_uuid(), $2, 'launch-list', 'email', $3, $4, $5)`, [demo.orgId, demo.programId, demo.placementId, from, demo.userId]);

  it('attaches later matching touches to the promoted placement and leaves earlier ones alone', async () => {
    const before = bind(800, null, { utm, arrived_at: '2026-10-01T10:00:00Z' });
    expect(await h.reasons(demo, [before])).toEqual(['ok']);
    await promote('2026-10-01T11:00:00Z');
    expect(await h.reasons(demo, [
      bind(801, null, { utm, arrived_at: '2026-10-01T10:59:59Z' }),
      bind(802, null, { utm, arrived_at: '2026-10-01T11:00:00Z' }),
      bind(803, null, { utm: { ...utm, medium: 'social' } }),
      bind(804, null, { utm: { source: 'launch-list' } }),
    ])).toEqual(['ok', 'ok', 'ok', 'ok']);
    const placements = [];
    for (const subject of [800, 801, 802, 803, 804]) {
      const [touch] = await touchesOf(subject);
      expect(touch).toMatchObject({ touch_type: 'utm_only', ref_integrity: 'utm_only', click_id: null, link_version_id: null });
      placements.push(touch?.placement_ref_id);
    }
    expect(placements).toEqual([null, null, demo.placementId, null, null]);
    expect((await touchesOf(802))[0]?.utm_json).toEqual({ source: 'launch-list', medium: 'email' });
  });

  it('rejects a bind without a ref and without a usable UTM', async () => {
    expect(await h.reasons(demo, [
      bind(810, null), bind(810, null, { utm: { source: '  ' } }), bind(810, null, { utm: { source: 'person%40example.invalid' } }),
    ])).toEqual(['invalid_schema', 'invalid_schema', 'invalid_schema']);
  });

  it('recognizes a repeated bind of the same bare link', async () => {
    const bare = () => bind(820, demo.refCode, { arrived_at: '2026-10-01T09:00:00Z' });
    expect(await h.reasons(demo, [bare(), bare(), bind(820, demo.refCode, { arrived_at: NOON })])).toEqual(['ok', 'duplicate_event', 'ok']);
    expect(await touchesOf(820)).toHaveLength(2);
  });
});
