import { REF_CODE_MAX_RETRIES } from '@waggle/contracts/constants';
import { generateRef7, isValidRef7 } from '@waggle/contracts/ref-codec';
import { createAppWebPool, createDb, type Database, isPgError, withSavepoint, withTenantTx } from '@waggle/db';
import { type Kysely, sql } from 'kysely';
import pg from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { idOf, readGolden, type TenantFixture, tenants } from './lib/fixtures';

const gf = readGolden<{ hostname: string; code: string; expected: { sqlstate: string; constraint: string } }>('gf-12');
const { hive: first, collision: second } = tenants;
const sharedHostId = uuidv7();

let db: Kysely<Database>;
beforeAll(async () => {
  const { migratorUrl, appWebUrl } = inject('skeleton');
  const migrator = new pg.Client({ connectionString: migratorUrl });
  await migrator.connect();
  await migrator.query(`insert into host (id, org_id, hostname, is_shared, status) values ($1, null, $2, true, 'active')`, [sharedHostId, gf.hostname]);
  await migrator.end();
  db = createDb(createAppWebPool({ connectionString: appWebUrl, max: 1 }));
});
afterAll(() => db?.destroy());

const bind = (tenant: TenantFixture, placementId: string, code: string) => withTenantTx(db, tenant.org_id, (trx) =>
  trx.insertInto('short_binding').values({ id: uuidv7(), host_id: sharedHostId, code, code_kind: 'canonical', org_id: tenant.org_id, placement_ref_id: placementId, schedule_json: {} }).execute());
const resolve = async (code: string) => (await sql<{ org_id: string; placement_ref_id: string }>`select org_id, placement_ref_id from resolve_short_binding(${sharedHostId}, ${code})`.execute(db)).rows;

describe('WS-4: two tenants on one shared host', () => {
  it('GF-12: gives a code to the first tenant only and resolves it to that tenant', async () => {
    await bind(first, idOf(first, 'placement_ref'), gf.code);
    await expect(bind(second, idOf(second, 'placement_ref'), gf.code)).rejects.toMatchObject({ code: gf.expected.sqlstate, constraint: gf.expected.constraint });
    expect(await resolve(gf.code)).toEqual([{ org_id: first.org_id, placement_ref_id: idOf(first, 'placement_ref') }]);
  });

  it('lets the second tenant publish under a freshly generated code within the retry budget', async () => {
    const candidates = [gf.code, gf.code, generateRef7()]; // two forced collisions, then a random code
    const placementId = uuidv7();
    const published = await withTenantTx(db, second.org_id, async (trx) => {
      for (let attempt = 0; attempt < REF_CODE_MAX_RETRIES; attempt += 1) {
        const code = candidates[attempt] ?? generateRef7();
        try {
          await withSavepoint(trx, 'sp_publish', async () => {
            await trx.insertInto('placement_ref').values({
              org_id: second.org_id, id: placementId, program_id: idOf(second, 'program'), source_bucket_id: idOf(second, 'source_bucket'),
              ref_code: code, label: 'Partner QR', is_universal_default: false, published_form: 'wrapped', destination_id: idOf(second, 'destination'),
            }).execute();
            await trx.insertInto('short_binding').values({ id: uuidv7(), host_id: sharedHostId, code, code_kind: 'canonical', org_id: second.org_id, placement_ref_id: placementId, schedule_json: {} }).execute();
          });
          return { code, attempts: attempt + 1 };
        } catch (error) {
          if (!isPgError(error, '23505')) throw error;
        }
      }
      throw new Error('retry budget exhausted');
    });
    expect(published.attempts).toBe(3);
    expect(isValidRef7(published.code)).toBe(true);
    expect(await resolve(published.code)).toEqual([{ org_id: second.org_id, placement_ref_id: placementId }]);
  });

  it('shows each tenant the shared host and its own host, and never the other binding', async () => {
    const seen = (tenant: TenantFixture) => withTenantTx(db, tenant.org_id, async (trx) => ({
      hosts: (await trx.selectFrom('host').select('hostname').orderBy('hostname').execute()).map((row) => row.hostname),
      orgs: [...new Set((await trx.selectFrom('short_binding').select('org_id').execute()).map((row) => row.org_id))],
    }));
    expect(await seen(first)).toEqual({ hosts: ['go.example.invalid', 'hive-demo.example.invalid'], orgs: [first.org_id] });
    expect(await seen(second)).toEqual({ hosts: ['collision-b.example.invalid', 'go.example.invalid'], orgs: [second.org_id] });
  });
});
