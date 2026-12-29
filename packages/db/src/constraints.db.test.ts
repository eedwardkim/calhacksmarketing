import pg from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { BANNED_SOURCE_BUCKET_KEYS, RESERVED_SLUGS } from '@waggle/contracts/constants';
import { createAppWebPool, createDb } from './pools';
import { isPgError, withSavepoint, withTenantTx, type TenantTx } from './tenant';
import { createScratchDatabase, type ScratchDatabase } from './testing/scratch';
import { inTenant, pgFailure, seedSharedHost, seedTenant, type SeededTenant } from './testing/seed';

let scratch: ScratchDatabase;
let db: pg.Client;
let t: SeededTenant;
let other: SeededTenant;
let sharedHost: string;

beforeAll(async () => {
  scratch = await createScratchDatabase(inject('templateDatabase'));
  db = new pg.Client({ connectionString: scratch.migratorUrl });
  await db.connect();
  t = await seedTenant(db, 'tenant-a', '7K3QXMT');
  other = await seedTenant(db, 'tenant-b', '7K3QXMT');
  sharedHost = await seedSharedHost(db, 'go.example.invalid');
});
afterAll(async () => {
  await db?.end();
  await scratch?.drop();
});

/** One statement in its own tenant transaction, rolled back unless `keep`. Returns the failure, if any. */
const ROLLBACK = new Error('rollback');
async function attempt(sql: string, params: unknown[] = [], org: SeededTenant = t) {
  const failure = await pgFailure(inTenant(db, org.orgId, async () => {
    await db.query(sql, params);
    await db.query('set constraints all immediate');
    throw ROLLBACK;
  }));
  return failure.code === undefined ? 'ok' : `${failure.code} ${failure.constraint ?? ''}`.trim();
}
const keep = (sql: string, params: unknown[] = []) => inTenant(db, t.orgId, () => db.query(sql, params));

describe('organization and program rules', () => {
  it('reserves every routing slug', async () => {
    for (const slug of RESERVED_SLUGS) {
      expect(await attempt(`update organization set slug = $1`, [slug])).toMatch(/^23514 organization_slug_/);
    }
    expect(await attempt(`update organization set slug = 'fine-slug'`)).toBe('ok');
  });

  it.each([
    ['M0', 'off', 'adult_18_plus', true], ['M1', 'off', 'mixed_or_unknown', true], ['M2', 'on', 'adult_18_plus', true], ['M2', 'consent_gated', 'adult_18_plus', true],
    ['M0', 'on', 'adult_18_plus', false], ['M1', 'consent_gated', 'adult_18_plus', false], ['M2', 'off', 'adult_18_plus', false],
    ['M0', 'off', 'under_18_forced_m0', true], ['M1', 'off', 'under_18_forced_m0', false], ['M2', 'on', 'under_18_forced_m0', false],
  ])('mode %s + cookie %s + %s allowed=%s', async (mode, cookie, age, allowed) => {
    const result = await attempt('update program set privacy_mode = $1, cookie_mode = $2, audience_age_policy = $3', [mode, cookie, age]);
    expect(result).toMatch(allowed ? /^ok$/ : /^23514 program_/);
  });

  it('allows one primary goal per program', async () => {
    expect(await attempt(
      `insert into program_stage (org_id, id, program_id, key, label, position, stage_kind, is_terminal, is_primary_goal, is_reversible, is_funnel_eligible, is_repeatable, is_decision_blind, supports_section_progress, entry_semantics)
       values ($1, $2, $3, 'second', 'Second', 2, 'custom', false, true, false, true, false, false, false, 'first_entry_only')`, [t.orgId, uuidv7(), t.programId]))
      .toBe('23505 uq_program_stage_primary_goal');
  });

  it('freezes program.slug once an event exists', async () => {
    expect(await attempt(`update program set slug = 'renamed'`)).toBe('ok');
    const sql = `with e as (insert into event (org_id, occurred_at, id, event_id, event_type, schema_version, program_id, payload_json, provenance)
      values ($1, '2026-06-01T00:00:00Z', $2, 'e', 'arrival', 1, $3, '{}', 'origin_measured')) select 1`;
    expect((await pgFailure(inTenant(db, t.orgId, async () => {
      await db.query(sql, [t.orgId, uuidv7(), t.programId]);
      await db.query(`update program set slug = 'renamed'`);
    }))).constraint).toBe('program_slug_immutable');
  });
});

describe('organization.default_host_id', () => {
  const rule = '23514 organization_default_host_available';
  const setDefault = (host: string | null, org: SeededTenant = t) => attempt('update organization set default_host_id = $1', [host], org);
  const insertHost = (client: pg.Client, id: string, orgId: string) =>
    client.query(`insert into host (id, org_id, hostname, is_shared, status) values ($1, $2, $3, false, 'active')`, [id, orgId, `${id}.example.invalid`]);
  let own: string;
  beforeAll(async () => {
    own = uuidv7();
    await inTenant(db, t.orgId, () => insertHost(db, own, t.orgId));
  });

  it('accepts a shared host or the own dedicated host, never the host of another tenant', async () => {
    expect(await setDefault(sharedHost)).toBe('ok');
    expect(await setDefault(own)).toBe('ok');
    expect(await setDefault(null)).toBe('ok');
    expect(await setDefault(own, other)).toBe(rule);
  });

  it('lets a transaction create the organization before its dedicated host', async () => {
    const orgId = uuidv7();
    const hostId = uuidv7();
    await inTenant(db, orgId, async () => {
      await db.query(`insert into organization (id, slug, name, default_host_id) values ($1, 'late-host', 'Late host', $2)`, [orgId, hostId]);
      await insertHost(db, hostId, orgId);
    });
    const { rows } = await inTenant(db, orgId, () => db.query('select default_host_id from organization'));
    expect(rows).toEqual([{ default_host_id: hostId }]);
  });

  it('judges the committed value only', async () => {
    const create = (slug: string, fix?: string) => {
      const orgId = uuidv7();
      return pgFailure(inTenant(db, orgId, async () => {
        await db.query('insert into organization (id, slug, name, default_host_id) values ($1, $2, $2, $3)', [orgId, slug, own]);
        if (fix) await db.query(fix);
      }));
    };
    expect(await create('borrowed-host')).toEqual({ code: '23514', constraint: 'organization_default_host_available' });
    expect((await create('fixed-host', 'update organization set default_host_id = null')).code).toBeUndefined();
    expect((await create('dropped-org', 'delete from organization')).code).toBeUndefined();
  });

  it('still checks the right tenant when the transaction moves app.org_id on, and restores it', async () => {
    await expect(inTenant(db, other.orgId, async () => {
      await db.query('update organization set default_host_id = $1', [own]);
      await db.query(`select set_config('app.org_id', $1, true)`, [t.orgId]); // the owner of that host
    })).rejects.toMatchObject({ code: '23514', constraint: 'organization_default_host_available' });

    await expect(inTenant(db, t.orgId, async () => {
      await db.query('update organization set default_host_id = $1', [own]);
      await db.query(`select set_config('app.org_id', $1, true)`, [other.orgId]);
      await db.query('set constraints all immediate');
      expect((await db.query(`select current_setting('app.org_id') as org`)).rows).toEqual([{ org: other.orgId }]);
      throw ROLLBACK;
    })).rejects.toBe(ROLLBACK);
  });
});

describe('buckets, placements and bindings', () => {
  const bucket = (key: string) => attempt(`insert into source_bucket (org_id, id, program_id, key, name, channel_group) values ($1, $2, $3, $4, 'n', 'g')`, [t.orgId, uuidv7(), t.programId, key]);

  it('never allows a computed row to become a bucket, in any spelling', async () => {
    for (const key of [...BANNED_SOURCE_BUCKET_KEYS, 'Unattributed', 'unregistered-link']) expect(await bucket(key)).toMatch(/^23514 source_bucket_key_/);
    expect(await bucket('partner_links')).toBe('ok');
  });

  it('forbids tags on a universal default and tags of the wrong dimension', async () => {
    const angle = uuidv7();
    await keep(`insert into program_tag (org_id, id, program_id, dimension, slug, label) values ($1, $2, $3, 'angle', 'speed', 'Speed')`, [t.orgId, angle, t.programId]);
    expect(await attempt('update placement_ref set angle_tag_id = $1', [angle])).toBe('23514 placement_ref_no_tags_on_default');
    expect(await attempt('update placement_ref set angle_tag_id = $1, is_universal_default = false', [angle])).toBe('ok');
    expect(await attempt('update placement_ref set format_tag_id = $1, is_universal_default = false', [angle])).toBe('23514 placement_ref_tag_dimension');
  });

  it('keeps a placement inside its own program', async () => {
    expect(await attempt(
      `with p as (insert into program (org_id, id, slug, name, timezone, currency, audience_age_policy) values ($1, $2, 'other', 'Other', 'UTC', 'USD', 'adult_18_plus'))
       update placement_ref set status = status`, [t.orgId, uuidv7()])).toBe('ok');
    const secondProgram = uuidv7();
    await keep(`insert into program (org_id, id, slug, name, timezone, currency, audience_age_policy) values ($1, $2, 'autumn', 'Autumn', 'UTC', 'USD', 'adult_18_plus')`, [t.orgId, secondProgram]);
    expect(await attempt(
      `insert into placement_ref (org_id, id, program_id, source_bucket_id, ref_code, label, is_universal_default, published_form, destination_id)
       values ($1, $2, $3, $4, 'ABCDEFG', 'x', false, 'direct', $5)`, [t.orgId, uuidv7(), secondProgram, t.bucketId, t.destinationId])).toMatch(/^23503/);
  });

  const bind = (org: SeededTenant, code: string, kind: string, host = sharedHost) =>
    attempt(`insert into short_binding (id, host_id, code, code_kind, org_id, placement_ref_id, schedule_json) values ($1, $2, $3, $4, $5, $6, '{}')`,
      [uuidv7(), host, code, kind, org.orgId, org.placementId], org);

  it('makes a code unique per host across tenants', async () => {
    await keep(`insert into short_binding (id, host_id, code, code_kind, org_id, placement_ref_id, schedule_json) values ($1, $2, '7K3QXMT', 'canonical', $3, $4, '{}')`, [uuidv7(), sharedHost, t.orgId, t.placementId]);
    expect(await bind(other, '7K3QXMT', 'canonical')).toBe('23505 uq_short_binding_host_code');
  });

  it('enforces alias and canonical code rules', async () => {
    const dedicated = uuidv7();
    await keep(`insert into host (id, org_id, hostname, is_shared, status) values ($1, $2, 'a.example.invalid', false, 'active')`, [dedicated, t.orgId]);
    expect(await bind(t, 'tenant-a/spring', 'alias')).toBe('ok');
    expect(await bind(t, 'spring', 'alias')).toBe('23514 short_binding_shared_alias_prefix');
    expect(await bind(t, 'tenant-b/spring', 'alias')).toBe('23514 short_binding_shared_alias_prefix');
    expect(await bind(t, 'spring', 'alias', dedicated)).toBe('ok');
    expect(await bind(t, 'abcdefg', 'alias', dedicated)).toBe('23514 short_binding_code_format');
    // Read by a person, i and l are 1 and o is 0: these would be looked up as canonical codes.
    for (const code of ['lo1a2b8', 'ioioioi', '7k3qxml']) expect(await bind(t, code, 'alias', dedicated), code).toBe('23514 short_binding_code_format');
    for (const code of ['summit2', 'lo1a2b', 'lo1a2b89', 'lo1a-b8']) expect(await bind(t, code, 'alias', dedicated), code).toBe('ok');
    expect(await bind(t, 'tenant-a/lo1a2b8', 'alias')).toBe('ok'); // the prefix keeps it apart
    expect(await bind(t, 'admin/x', 'alias', dedicated)).toBe('23514 short_binding_reserved_segment');
    expect(await bind(t, 'ZZZZZZZ', 'canonical', dedicated)).toBe('23514 short_binding_canonical_matches_ref');
    // Same answer for a dedicated host of another tenant and for a host that does not exist.
    expect(await bind(other, 'spring', 'alias', dedicated)).toBe('23514 short_binding_host_available');
    expect(await bind(other, 'spring', 'alias', uuidv7())).toBe('23514 short_binding_host_available');
  });

  it('checks published_form against reality at commit', async () => {
    const rule = '23514 placement_ref_published_form';
    expect(await attempt(`update placement_ref set published_form = 'both'`)).toBe('ok');
    expect(await attempt(`update placement_ref set published_form = 'both'`, [], other)).toBe(rule); // no binding
    expect(await attempt(`with c as (update connection set status = 'disabled') update placement_ref set published_form = 'direct'`)).toBe(rule);
    expect(await attempt(`with c as (update connection set capability_manifest_json = '{"supports_arrival_logging": false}') update placement_ref set published_form = 'direct'`)).toBe(rule);
    // Retiring the last binding under a wrapped placement breaks the promise as well.
    expect(await attempt(`with p as (update placement_ref set published_form = 'wrapped') update short_binding set status = 'retired'`)).toBe(rule);
    // A retired placement no longer promises anything.
    expect(await attempt(`with p as (update placement_ref set published_form = 'wrapped', status = 'retired', retired_at = now()) update short_binding set status = 'retired'`)).toBe('ok');
  });

  describe('published_form when its connection changes', () => {
    const rule = '23514 placement_ref_published_form';
    const change = (sql: string, params: unknown[] = []) => attempt(sql, params, other); // one direct placement, one connection
    const arrivals = (value: unknown) => change('update connection set capability_manifest_json = $1', [JSON.stringify({ supports_arrival_logging: value })]);

    it('refuses to disable, delete, move or downgrade the last connection that logs arrivals', async () => {
      const program = uuidv7();
      await inTenant(db, other.orgId, () => db.query(`insert into program (org_id, id, slug, name, timezone, currency, audience_age_policy) values ($1, $2, 'autumn', 'Autumn', 'UTC', 'USD', 'adult_18_plus')`, [other.orgId, program]));
      for (const status of ['disabled', 'error', 'pending']) expect(await change('update connection set status = $1', [status])).toBe(rule);
      expect(await change('delete from connection')).toBe(rule);
      expect(await change('update connection set program_id = $1', [program])).toBe(rule);
      expect(await change('update connection set program_id = null')).toBe(rule);
      expect(await change(`update connection set capability_manifest_json = '{}'`)).toBe(rule);
      // Anything but a JSON true is "no", and never a cast error.
      for (const value of [false, null, 'true', 'maybe', 1, [true]]) expect(await arrivals(value), JSON.stringify(value)).toBe(rule);
    });

    it('allows changes that keep the promise', async () => {
      expect(await arrivals(true)).toBe('ok');
      expect(await change(`update connection set display_name = 'Renamed', last_sync_at = now()`)).toBe('ok');
      const swap = `insert into connection (org_id, id, program_id, connector_type, display_name, capability_manifest_json, status)
        select org_id, $1, program_id, connector_type, 'Replacement', capability_manifest_json, 'active' from connection where id = $2`;
      const swapped = await pgFailure(inTenant(db, other.orgId, async () => {
        await db.query('update connection set status = $1 where id = $2', ['disabled', other.connectionId]); // deferred, so the order is free
        await db.query(swap, [uuidv7(), other.connectionId]);
        await db.query('set constraints all immediate');
        throw ROLLBACK;
      }));
      expect(swapped.code).toBeUndefined();
    });

    it('judges each program by its own placements', async () => {
      const program = uuidv7(); // logs arrivals, publishes nothing
      expect(await pgFailure(inTenant(db, other.orgId, async () => {
        await db.query(`insert into program (org_id, id, slug, name, timezone, currency, audience_age_policy) values ($1, $2, 'quiet', 'Quiet', 'UTC', 'USD', 'adult_18_plus')`, [other.orgId, program]);
        await db.query(`insert into connection (org_id, id, program_id, connector_type, display_name, capability_manifest_json, status) values ($1, $2, $3, 'webhook-generic', 'Quiet', '{"supports_arrival_logging": true}', 'active')`, [other.orgId, uuidv7(), program]);
        await db.query(`update connection set status = 'disabled' where program_id = $1`, [program]);
        await db.query('set constraints all immediate');
        throw ROLLBACK;
      }))).toEqual({ code: undefined, constraint: undefined });
    });

    it('lets the other connections of an already broken program change', async () => {
      const failure = await pgFailure(inTenant(db, other.orgId, async () => {
        const [mailer, silent] = [uuidv7(), uuidv7()];
        await db.query(`insert into connection (org_id, id, program_id, connector_type, display_name, capability_manifest_json, status) values
          ($1, $2, $4, 'mailer', 'Mailer', '{"supports_arrival_logging": false}', 'active'), ($1, $3, $4, 'mailer', 'No answer', '{}', 'active')`, [other.orgId, mailer, silent, other.programId]);
        await db.query('alter table connection disable trigger enforce_published_form_on_connection'); // rolled back below
        await db.query(`update connection set status = 'disabled' where id = $1`, [other.connectionId]);
        await db.query('alter table connection enable trigger enforce_published_form_on_connection');
        await db.query(`update connection set status = 'error' where id = $1`, [mailer]);
        await db.query(`update connection set capability_manifest_json = capability_manifest_json || '{"supports_opt_out": true}' where id = $1`, [other.connectionId]);
        await db.query('delete from connection where id in ($1, $2)', [mailer, silent]);
        await db.query('set constraints all immediate');
        throw ROLLBACK;
      }));
      expect(failure).toEqual({ code: undefined, constraint: undefined });
    });

    it('ignores retired and wrapped placements', async () => {
      expect(await change(`with p as (update placement_ref set status = 'retired', retired_at = now()) update connection set status = 'disabled'`)).toBe('ok');
      const wrapped = `with b as (insert into short_binding (id, host_id, code, code_kind, org_id, placement_ref_id, schedule_json) values ($1, $2, 'tenant-b/spring', 'alias', $3, $4, '{}')),
        p as (update placement_ref set published_form = $5) update connection set status = 'disabled'`;
      const params = [uuidv7(), sharedHost, other.orgId, other.placementId];
      expect(await change(wrapped, [...params, 'wrapped'])).toBe('ok');
      // Published first and judged on its own, so that only the connection trigger can refuse the second step.
      expect(await pgFailure(inTenant(db, other.orgId, async () => {
        await db.query(`insert into short_binding (id, host_id, code, code_kind, org_id, placement_ref_id, schedule_json) values ($1, $2, 'tenant-b/spring', 'alias', $3, $4, '{}')`, params);
        await db.query(`update placement_ref set published_form = 'both'`);
        await db.query('set constraints all immediate');
        await db.query('set constraints all deferred');
        await db.query(`update connection set status = 'disabled'`);
      }))).toEqual({ code: '23514', constraint: 'placement_ref_published_form' });
    });

    it('checks the right tenant when the transaction moves app.org_id on, and restores it', async () => {
      await expect(inTenant(db, other.orgId, async () => {
        await db.query(`update connection set status = 'disabled'`);
        await db.query(`select set_config('app.org_id', $1, true)`, [t.orgId]);
      })).rejects.toMatchObject({ code: '23514', constraint: 'placement_ref_published_form' });

      await expect(inTenant(db, other.orgId, async () => {
        await db.query('update connection set status = status');
        await db.query(`select set_config('app.org_id', $1, true)`, [t.orgId]);
        await db.query('set constraints all immediate');
        expect((await db.query(`select current_setting('app.org_id') as org`)).rows).toEqual([{ org: t.orgId }]);
        throw ROLLBACK;
      })).rejects.toBe(ROLLBACK);
    });
  });

  it('still checks earlier tenants when one transaction moves app.org_id on', async () => {
    await expect(inTenant(db, other.orgId, async () => {
      await db.query(`update placement_ref set published_form = 'wrapped'`);
      await db.query(`select set_config('app.org_id', $1, true)`, [t.orgId]);
    })).rejects.toMatchObject({ code: '23514', constraint: 'placement_ref_published_form' });
  });

  it('normalizes utm_match_rule keys and keeps link_version append-only', async () => {
    const rule = (source: string) => attempt(`insert into utm_match_rule (org_id, id, program_id, utm_source, utm_medium, placement_ref_id, effective_from, created_by) values ($1, $2, $3, $4, 'email', $5, now(), $6)`, [t.orgId, uuidv7(), t.programId, source, t.placementId, t.userId]);
    expect(await rule('newsletter')).toBe('ok');
    for (const source of ['Newsletter', ' newsletter', '', 'x'.repeat(129)]) expect(await rule(source)).toBe('23514 utm_match_rule_normalized');

    const id = uuidv7();
    await keep(`insert into link_version (org_id, id, placement_ref_id, version, destination_url, source_bucket_id, effective_from) values ($1, $2, $3, 1, 'https://origin.example.invalid/', $4, now())`, [t.orgId, id, t.placementId, t.bucketId]);
    const web = new pg.Client({ connectionString: scratch.appWebUrl });
    await web.connect();
    try {
      const as = (sql: string) => pgFailure(inTenant(web, t.orgId, () => web.query(sql)));
      expect((await as(`update link_version set destination_url = 'https://evil.example.invalid/'`)).code).toBe('42501');
      expect((await as('delete from link_version')).code).toBe('42501');
      expect((await as(`update link_version set effective_to = now() + interval '1 day'`)).code).toBeUndefined();
      expect((await as('delete from audit_log')).code).toBe('42501');
      expect((await as(`update audit_log set reason = 'x'`)).code).toBe('42501');
    } finally {
      await web.end();
    }
  });
});

describe('costs', () => {
  const insert = (fields: Record<string, unknown>) => {
    const row = { org_id: t.orgId, id: uuidv7(), program_id: t.programId, scope_kind: 'source_bucket', source_bucket_id: t.bucketId, period_start: '2026-05-01', period_end: '2026-05-31', entry_kind: 'actual', allocation_mode: 'additive', cash_cents: 0, labor_minutes: 0, currency: 'USD', provenance: 'first_party', ...fields };
    const names = Object.keys(row);
    return { sql: `insert into cost_entry (${names.join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')}) returning loaded_cents::int`, values: Object.values(row) };
  };
  const tryInsert = (fields: Record<string, unknown>) => { const q = insert(fields); return attempt(q.sql, q.values); };

  it.each([[1, 29, 0], [1, 30, 1], [1, 31, 1], [60, 3000, 3000], [20, 100, 33], [40, 100, 67]])('rounds %i min at %i c/h half up to %i c', async (minutes, rate, expected) => {
    const q = insert({ labor_minutes: minutes, labor_rate_cents_snapshot: rate, cash_cents: 100, in_kind_cents: 10 });
    await expect(inTenant(db, t.orgId, async () => {
      expect((await db.query(q.sql, q.values)).rows).toEqual([{ loaded_cents: 110 + expected }]);
      throw ROLLBACK;
    })).rejects.toBe(ROLLBACK);
  });

  it('rejects inconsistent entries', async () => {
    expect(await tryInsert({})).toBe('ok');
    expect(await tryInsert({ currency: 'EUR' })).toBe('23514 cost_entry_currency_matches_program');
    expect(await tryInsert({ labor_minutes: 5 })).toBe('23514 cost_entry_labor_rate');
    expect(await tryInsert({ scope_kind: 'shared_overhead', source_bucket_id: null })).toBe('23514 cost_entry_drop_key');
    expect(await tryInsert({ scope_kind: 'shared_overhead', source_bucket_id: null, drop_key: 'print-run' })).toBe('ok');
    expect(await tryInsert({ scope_kind: 'placement_ref' })).toBe('23514 cost_entry_scope_target');
    expect(await tryInsert({ period_start: '2026-06-01' })).toBe('23514 cost_entry_period');
    expect(await tryInsert({ cash_cents: -1 })).toMatch(/^23514/);
  });

  it('allows one active entry per key and supports supersede-before-insert', async () => {
    const first = insert({});
    const second = insert({});
    await inTenant(db, t.orgId, () => db.query(first.sql, first.values));
    expect(await attempt(second.sql, second.values)).toBe('23505 uq_cost_entry_active');
    await inTenant(db, t.orgId, async () => {
      await db.query(`update cost_entry set status = 'superseded', superseded_by_id = $1 where id = $2`, [second.values[1], first.values[1]]);
      await db.query(second.sql, second.values);
    });
    expect(await attempt(`update program set currency = 'EUR'`)).toBe('23514 cost_entry_currency_matches_program');
  });

  it('never stores uncosted as zero', async () => {
    const rollup = (status: string, cents: number | null) => attempt(`insert into rollup_daily (id, org_id, program_id, day, click_origin, provenance, cost_status, cash_cents, loaded_cents) values ($1, $2, $3, '2026-05-01', 'none', 'first_party', $4, $5, $5)`, [uuidv7(), t.orgId, t.programId, status, cents]);
    expect(await rollup('uncosted', null)).toBe('ok');
    expect(await rollup('actual', 0)).toBe('ok');
    expect(await rollup('uncosted', 0)).toBe('23514 rollup_daily_uncosted_is_null');
    expect(await rollup('actual', null)).toBe('23514 rollup_daily_uncosted_is_null');
  });
});

describe('rollup click origins', () => {
  it('keeps every click counter on its own measurement point', async () => {
    const rollup = (origin: string, counter: string) => attempt(`insert into rollup_daily (id, org_id, program_id, day, click_origin, provenance, ${counter}) values ($1, $2, $3, '2026-05-01', $4, 'first_party', 1)`, [uuidv7(), t.orgId, t.programId, origin]);
    const allowed: Record<string, string[]> = { edge_clicks: ['edge_redirect'], origin_arrivals: ['origin_arrival'], carry_hits: ['origin_arrival', 'none'] };
    for (const [counter, origins] of Object.entries(allowed)) {
      for (const origin of ['edge_redirect', 'origin_arrival', 'none']) {
        expect(await rollup(origin, counter), `${counter} on ${origin}`).toBe(origins.includes(origin) ? 'ok' : '23514 rollup_daily_click_origin_split');
      }
    }
  });
});

describe('identity, events and seals', () => {
  it('refuses raw identities and emails in event payloads and subject ids', async () => {
    const event = (payload: unknown) => attempt(`insert into event (org_id, occurred_at, id, event_id, event_type, schema_version, payload_json, provenance) values ($1, '2026-06-01T00:00:00Z', $2, 'e', 'arrival', 1, $3, 'first_party')`, [t.orgId, uuidv7(), JSON.stringify(payload)]);
    expect(await event({ erased: true })).toBe('ok');
    for (const bad of [{ external_subject_id: 'v1_x' }, { nested: [{ referrer_subject_id: 'v1_x' }] }, { note: 'write to someone@example.invalid' }]) {
      expect(await event(bad)).toBe('23514 event_payload_no_raw_identity');
    }
    expect(await attempt(`update subject set external_subject_id = 'person@example.invalid'`)).toBe('23514 subject_external_id_opaque');
  });

  it('accepts only erasure tombstones and only the sealed provenance allowlist', async () => {
    const tombstone = (reason: string) => attempt(`insert into erasure_tombstone values ($1, $2, 'origin', now(), $3)`, [t.orgId, `el_v1_${'0'.repeat(64)}`, reason]);
    expect([await tombstone('erased'), await tombstone('opt_out')]).toEqual(['ok', '23514 erasure_tombstone_reason_check']);
    const seal = (provenance: string) => attempt(`insert into rollup_sealed values ($1, $2, $3, now(), $4, '{}', $5)`, [t.orgId, uuidv7(), t.programId, '0'.repeat(64), provenance]);
    for (const ok of ['first_party', 'edge_measured', 'origin_measured', 'client_supplied']) expect(await seal(ok)).toBe('ok');
    for (const bad of ['linkedin_api', 'platform_reported', 'estimated']) expect(await seal(bad)).toBe('23514 rollup_sealed_provenance_check');
  });

  it('unlinks referred subjects when the referrer is erased', async () => {
    const referrer = uuidv7();
    await keep(`insert into subject (org_id, id, identity_namespace, external_subject_id, hmac_key_version, first_seen_program_id) values ($1, $2, 'origin', 'v1_ref', 1, $3)`, [t.orgId, referrer, t.programId]);
    await keep('update subject set referrer_subject_id = $1 where id = $2', [referrer, t.subjectId]);
    await keep('delete from subject where id = $1', [referrer]);
    const { rows } = await inTenant(db, t.orgId, () => db.query('select org_id, referrer_subject_id from subject where id = $1', [t.subjectId]));
    expect(rows).toEqual([{ org_id: t.orgId, referrer_subject_id: null }]);
  });

  it('requires a connector on ingest keys and has no edge_ingest scope', async () => {
    const key = (scope: string, connector: string | null) => attempt(`insert into api_key (org_id, id, connector_id, key_prefix, key_hash, scope, last_four) values ($1, $2, $3, 'zzzz9999', $4, $5, 'abcd')`, [t.orgId, uuidv7(), connector, 'f'.repeat(64), scope]);
    expect(await key('ingest', t.connectionId)).toBe('ok');
    expect(await key('query', null)).toBe('ok');
    expect(await key('ingest', null)).toBe('23514 api_key_ingest_needs_connector');
    expect(await key('edge_ingest', t.connectionId)).toBe('23514 api_key_scope_check');
  });
});

describe('touch uniqueness and the SAVEPOINT retry contract', () => {
  const click = '010203040506';
  const touch = (subjectId: string, overrides: Record<string, unknown> = {}) => ({
    org_id: t.orgId, id: uuidv7(), program_id: t.programId, subject_id: subjectId, placement_ref_id: t.placementId, click_id: click as string | null,
    touch_type: 'click' as const, touch_class: 'click' as 'click' | 'shared', click_origin: 'edge_redirect' as const, carried_by: 'url' as const,
    ref_integrity: 'signed_click' as const, registry_status: 'verified' as const, is_nurture: false, arrived_at: new Date('2026-06-01T00:00:00Z'), bound_at: new Date('2026-06-01T00:01:00Z'), ...overrides,
  });

  /** The reference algorithm from V3 §3.4. */
  async function bindTouch(trx: TenantTx, subjectId: string): Promise<'click' | 'shared' | 'duplicate'> {
    try {
      await withSavepoint(trx, 'sp_touch_click', () => trx.insertInto('touch').values(touch(subjectId)).execute());
      return 'click';
    } catch (error) {
      if (!isPgError(error, '23505', 'uq_touch_single_click')) throw error;
    }
    try {
      await withSavepoint(trx, 'sp_touch_shared', () => trx.insertInto('touch').values(touch(subjectId, { touch_class: 'shared' })).execute());
      return 'shared';
    } catch (error) {
      if (!isPgError(error, '23505', 'uq_touch_subject_click')) throw error;
      return 'duplicate';
    }
  }

  it('gives the first subject the click, later subjects shared, and treats re-sends as duplicates, in one transaction', async () => {
    const second = uuidv7();
    await keep(`insert into subject (org_id, id, identity_namespace, external_subject_id, hmac_key_version, first_seen_program_id) values ($1, $2, 'origin', 'v1_second', 1, $3)`, [t.orgId, second, t.programId]);
    const kysely = createDb(createAppWebPool({ connectionString: scratch.appWebUrl, max: 1 }));
    try {
      const outcome = await withTenantTx(kysely, t.orgId, async (trx) => {
        const results = [];
        for (const subject of [t.subjectId, second, t.subjectId, second]) results.push(await bindTouch(trx, subject));
        return { results, rows: await trx.selectFrom('touch').select(['subject_id', 'touch_class']).orderBy('touch_class').execute() };
      });
      expect(outcome).toEqual({
        results: ['click', 'shared', 'duplicate', 'duplicate'],
        rows: [{ subject_id: t.subjectId, touch_class: 'click' }, { subject_id: second, touch_class: 'shared' }],
      });
    } finally {
      await kysely.destroy();
    }
  });

  it('dedupes bare and utm touches with NULLs treated as equal, and requires a placement for click ids', async () => {
    const utm = `insert into touch (org_id, id, program_id, subject_id, touch_type, touch_class, click_origin, carried_by, ref_integrity, registry_status, is_nurture, utm_json, arrived_at, bound_at, click_id)
      values ($1, $2, $3, $4, 'utm_only', 'click', 'none', 'url', 'utm_only', 'unverified', false, '{"source":"x"}', '2026-06-01', '2026-06-01', $5)`;
    await keep(utm, [t.orgId, uuidv7(), t.programId, t.subjectId, null]);
    expect(await attempt(utm, [t.orgId, uuidv7(), t.programId, t.subjectId, null])).toBe('23505 uq_touch_bare_or_utm');
    expect(await attempt(utm, [t.orgId, uuidv7(), t.programId, t.subjectId, click])).toBe('23514 touch_click_needs_placement');
  });
});

describe('review window mutex (V3 §5.2)', () => {
  const membership = (role: string, canExport = false) => ({ sql: `insert into membership (org_id, user_id, role, can_export_contacts) values ($1, $2, $3, $4)`, values: [t.orgId, t.userId, role, canExport] });
  const grant = (role: string, canExport = false) => ({ sql: `insert into program_role_grant (org_id, program_id, user_id, role, can_export_contacts) values ($1, $2, $3, $4, $5)`, values: [t.orgId, t.programId, t.userId, role, canExport] });
  const window = (open: boolean) => ({ sql: `update program set review_window_active = $1 where id = $2`, values: [open, t.programId] });

  async function sequence(...steps: { sql: string; values: unknown[] }[]) {
    const failure = await pgFailure(inTenant(db, t.orgId, async () => {
      for (const step of steps) await db.query(step.sql, step.values);
      throw ROLLBACK;
    }));
    return failure.code === undefined ? 'ok' : `${failure.code} ${failure.constraint}`;
  }
  const blocked = '23514 enforce_review_window_mutex';

  it('forbids can_export_contacts on a reviewer row in every state', async () => {
    expect(await sequence(membership('reviewer', true))).toBe('23514 membership_reviewer_no_export');
    expect(await sequence(grant('reviewer', true))).toBe('23514 program_role_grant_reviewer_no_export');
  });

  it('allows the combination while closed but then refuses to open the window', async () => {
    for (const pair of [[membership('outreach'), grant('reviewer')], [membership('reviewer'), grant('outreach')], [membership('reviewer'), grant('marketer', true)]] as const) {
      expect(await sequence(...pair)).toBe('ok');
      expect(await sequence(...pair, window(true))).toBe(blocked);
    }
  });

  it('blocks the combination while open, in both orders and through updates', async () => {
    expect(await sequence(window(true), membership('outreach'), grant('reviewer'))).toBe(blocked);
    expect(await sequence(window(true), membership('reviewer'), grant('outreach'))).toBe(blocked);
    expect(await sequence(window(true), grant('reviewer'), membership('outreach'))).toBe(blocked);
    expect(await sequence(window(true), grant('outreach', true), membership('reviewer'))).toBe(blocked);
    expect(await sequence(window(true), membership('reviewer'), grant('marketer', true))).toBe(blocked);
    expect(await sequence(window(true), membership('reviewer'), grant('analyst'), { sql: `update program_role_grant set role = 'outreach'`, values: [] })).toBe(blocked);
  });

  it('allows single-sided roles while open, and closing or reopening without a conflict', async () => {
    expect(await sequence(window(true), membership('owner'), grant('outreach', true))).toBe('ok');
    expect(await sequence(window(true), membership('admin'), grant('reviewer'))).toBe('ok');
    expect(await sequence(membership('outreach'), window(true), window(false), window(true))).toBe('ok');
  });

  it('survives READ COMMITTED races without a missed conflict or a deadlock', async () => {
    const other1 = new pg.Client({ connectionString: scratch.migratorUrl });
    const other2 = new pg.Client({ connectionString: scratch.migratorUrl });
    await Promise.all([other1.connect(), other2.connect()]);
    const start = async (client: pg.Client, step: { sql: string; values: unknown[] }) => {
      await client.query('begin');
      await client.query(`select set_config('app.org_id', $1, true)`, [t.orgId]);
      return client.query(step.sql, step.values);
    };
    const reset = async () => { for (const s of ['delete from program_role_grant', 'delete from membership', 'update program set review_window_active = false']) await keep(s); };
    // Two grants at once while the window is open; then a grant racing the window opening, both ways.
    const races = [
      { before: [window(true)], first: membership('outreach'), second: grant('reviewer') },
      { before: [membership('reviewer')], first: grant('outreach'), second: window(true) },
      { before: [membership('reviewer')], first: window(true), second: grant('outreach') },
    ];
    try {
      for (const race of races) {
        await reset();
        for (const step of race.before) await keep(step.sql, step.values);
        await start(other1, race.first);
        const second = pgFailure(start(other2, race.second)); // must block on the program row lock
        await waitForBlockedBackend(other1);
        await other1.query('commit');
        expect(await second).toEqual({ code: '23514', constraint: 'enforce_review_window_mutex' });
        await other2.query('rollback');
      }
    } finally {
      await Promise.all([other1.end(), other2.end()]);
      await reset();
    }
  });

  async function waitForBlockedBackend(client: pg.Client) {
    for (let i = 0; i < 100; i += 1) {
      const { rows } = await client.query<{ n: number }>(`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
      if ((rows[0]?.n ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('the second transaction did not block on the program row lock');
  }
});

describe('r2_replay_object atomic claim', () => {
  it('claims once, refuses while leased or completed, and reclaims failed or expired leases', async () => {
    const worker = new pg.Client({ connectionString: scratch.appWorkerUrl });
    await worker.connect();
    const claim = async () => (await worker.query(
      `INSERT INTO r2_replay_object (bucket_prefix, object_key, etag, status, attempts) VALUES ('dlq', 'k', 'e', 'processing', 1)
       ON CONFLICT (bucket_prefix, object_key, etag) DO UPDATE SET status='processing', attempts=r2_replay_object.attempts+1, updated_at=now()
       WHERE r2_replay_object.status='failed' OR (r2_replay_object.status='processing' AND r2_replay_object.updated_at < now() - interval '900 seconds') RETURNING attempts`)).rows;
    try {
      expect(await claim()).toEqual([{ attempts: 1 }]);
      expect(await claim()).toEqual([]);
      await worker.query(`update r2_replay_object set updated_at = now() - interval '901 seconds'`);
      expect(await claim()).toEqual([{ attempts: 2 }]);
      await worker.query(`update r2_replay_object set status = 'failed'`);
      expect(await claim()).toEqual([{ attempts: 3 }]);
      await worker.query(`update r2_replay_object set status = 'completed'`);
      expect(await claim()).toEqual([]);
    } finally {
      await worker.end();
    }
  });
});
