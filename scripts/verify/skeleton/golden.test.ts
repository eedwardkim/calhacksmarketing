import { readdirSync } from 'node:fs';
import { EventEnvelopeSchema } from '@waggle/contracts/dtos';
import { REASON_CODES } from '@waggle/contracts/enums';
import { createAppWebPool, createDb, type Database, isPgError, type TenantTx, withSavepoint, withTenantTx } from '@waggle/db';
import type { Kysely } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { webhookGenericConnector } from '../../../packages/connector-sdk/src/index';
import { hiveConnector } from '../../../packages/connectors/hive/src/index';
import { idOf, readGolden, rowsOf, tenants } from './lib/fixtures';

const tenant = tenants.hive;
const org_id = tenant.org_id;
const program_id = idOf(tenant, 'program');
const placement_ref_id = idOf(tenant, 'placement_ref');

let db: Kysely<Database>;
beforeAll(() => { db = createDb(createAppWebPool({ connectionString: inject('skeleton').appWebUrl, max: 1 })); });
afterAll(() => db?.destroy());

/** Rolls back, so these rows never reach the pages the other suites assert on. */
async function inRolledBackTx(run: (trx: TenantTx) => Promise<void>): Promise<void> {
  const rollback = new Error('rollback');
  await withTenantTx(db, org_id, async (trx) => {
    await run(trx);
    throw rollback;
  }).catch((error: unknown) => { if (error !== rollback) throw error; });
}

describe('golden cases on the B0 schema', () => {
  it('GF-08: the first subject of a click owns it, later subjects share it', async () => {
    const gf = readGolden<{ click_id: string; binds: { subject: number; expected: string }[] }>('gf-08');
    await inRolledBackTx(async (trx) => {
      const subjects = new Map<number, string>();
      for (const { subject } of gf.binds) {
        if (subjects.has(subject)) continue;
        const id = uuidv7();
        subjects.set(subject, id);
        await trx.insertInto('subject').values({ org_id, id, identity_namespace: 'golden', external_subject_id: `gf08-${subject}`, hmac_key_version: 1, first_seen_program_id: program_id }).execute();
      }
      const insert = (subject_id: string, touch_class: 'click' | 'shared') => withSavepoint(trx, 'sp_touch', () => trx.insertInto('touch').values({
        org_id, id: uuidv7(), program_id, subject_id, placement_ref_id, click_id: gf.click_id, touch_type: 'click', touch_class, click_origin: 'edge_redirect',
        carried_by: 'url', ref_integrity: 'signed_click', registry_status: 'verified', is_nurture: false, arrived_at: '2026-10-01T12:00:00Z', bound_at: '2026-10-01T12:01:00Z',
      }).execute());
      const bind = async (subjectId: string) => {
        for (const touchClass of ['click', 'shared'] as const) {
          try {
            await insert(subjectId, touchClass);
            return touchClass;
          } catch (error) {
            if (isPgError(error, '23505', 'uq_touch_subject_click')) return 'duplicate';
            if (!isPgError(error, '23505', 'uq_touch_single_click')) throw error;
          }
        }
        throw new Error('the shared retry must not hit uq_touch_single_click');
      };
      const outcomes = [];
      for (const { subject } of gf.binds) outcomes.push(await bind(subjects.get(subject) ?? ''));
      expect(outcomes).toEqual(gf.binds.map((entry) => entry.expected));
    });
  });

  it('GF-13: computes loaded cost half up, and separates zero from uncosted', async () => {
    interface CostCase { name: string; scope_kind: 'source_bucket' | 'placement_ref' | 'shared_overhead'; entry_kind: 'preset' | 'actual'; allocation_mode: 'additive' | 'carve_out'; cash_cents: number; labor_minutes: number; labor_rate_cents_snapshot: number | null; in_kind_cents: number; drop_key?: string; expected_loaded_cents: number }
    const gf = readGolden<{ entries: CostCase[]; expected: { carve_out_residual_cents: number } }>('gf-13');
    await inRolledBackTx(async (trx) => {
      const { currency } = await trx.selectFrom('program').select('currency').where('id', '=', program_id).executeTakeFirstOrThrow();
      const loaded = new Map<string, number>();
      for (const { name, expected_loaded_cents, ...entry } of gf.entries) {
        const row = await trx.insertInto('cost_entry').values({
          org_id, id: uuidv7(), program_id, ...entry, period_start: '2026-10-01', period_end: '2026-10-31', currency, provenance: 'first_party',
          source_bucket_id: entry.scope_kind === 'source_bucket' ? idOf(tenant, 'source_bucket') : null,
          placement_ref_id: entry.scope_kind === 'placement_ref' ? placement_ref_id : null,
        }).returning('loaded_cents').executeTakeFirstOrThrow();
        expect(Number(row.loaded_cents), name).toBe(expected_loaded_cents);
        loaded.set(entry.scope_kind, (loaded.get(entry.scope_kind) ?? 0) + Number(row.loaded_cents));
      }
      expect((loaded.get('source_bucket') ?? 0) - (loaded.get('placement_ref') ?? 0)).toBe(gf.expected.carve_out_residual_cents);
    });
  });
});

describe('golden data stays valid against the contracts', () => {
  const names = readdirSync(new URL('../../../infra/fixtures/golden/', import.meta.url)).filter((file) => /^gf-\d+\.json$/.test(file)).map((file) => file.slice(0, -'.json'.length));

  it('has every core case, and only valid event envelopes', () => {
    expect(names.sort()).toEqual(['01', '02', '03', '07', '08', '09', '10', '12', '13', '14', '15', '22'].map((n) => `gf-${n}`));
    for (const name of names) {
      for (const event of readGolden<{ events?: unknown[] }>(name).events ?? []) expect(EventEnvelopeSchema.safeParse(event).error, name).toBeUndefined();
    }
  });

  it('GF-09: gives L4 both sides of the retirement boundary for signed and bare refs', () => {
    // Data only. The rule itself belongs to the ingest pipeline, which B0 stubs.
    const { cases, retired_at } = readGolden<{ retired_at: string; cases: { ref_integrity: string; minted_at: string | null; arrived_at: string; expected: string }[] }>('gf-09');
    for (const integrity of ['signed_click', 'registry_bare']) {
      expect(cases.filter((entry) => entry.ref_integrity === integrity).map((entry) => entry.expected)).toEqual(['ok', 'retired_ref']);
    }
    for (const entry of cases) {
      expect(REASON_CODES).toContain(entry.expected);
      expect((entry.minted_at ?? entry.arrived_at) >= retired_at).toBe(entry.expected === 'retired_ref');
    }
  });

  it('stores the manifest the progress-capable connector really declares', () => {
    expect(rowsOf(tenant, 'connection').map((row) => row.capability_manifest_json)).toEqual([hiveConnector.manifest]);
  });

  it('stores the manifest of the generic webhook connector for the tenants that use it', () => {
    for (const other of [tenants.nonHive, tenants.collision]) {
      expect(rowsOf(other, 'connection').map((row) => row.capability_manifest_json), other.fixture).toEqual([webhookGenericConnector.manifest]);
    }
  });
});
