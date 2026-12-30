import { deriveExternalSubjectId } from '@waggle/conversion-sdk';
import { createProvenanceFirewallPort } from '@waggle/governance';
import type { OriginSimulator } from '@waggle/simulator';
import pg from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { idOf, rowsOf, tenants } from '../../../../scripts/verify/skeleton/lib/fixtures';
import { ORG, OTHER_ORG, PROGRAM, SIBLING_PROGRAM } from './ids';

// What the browser tests find in the database, on top of the golden tenants. All of it is synthetic.

export const CONNECTION = idOf(tenants.hive, 'connection');
const FLYERS = idOf(tenants.hive, 'source_bucket', { key: 'campus_flyers' });
const FLYER_LINK = idOf(tenants.hive, 'placement_ref');
const stage = (key: string) => idOf(tenants.hive, 'program_stage', { key });

export const memberOf = (tenant: (typeof tenants)[keyof typeof tenants]) => rowsOf(tenant, 'membership')[0]?.user_id as string;

/** People at the simulated origin. More than two pages of 50. */
export const INCOMPLETE_PEOPLE = 120;

export interface People {
  owner: string;
  otherOwner: string;
  outreach: string;
  /** Belongs to both organizations. */
  both: string;
}

export async function arrange(migratorUrl: string, origin: OriginSimulator): Promise<People> {
  const client = new pg.Client({ connectionString: migratorUrl });
  await client.connect();
  const inOrg = async (orgId: string, run: () => Promise<void>) => {
    await client.query('begin');
    await client.query(`select set_config('app.org_id', $1, true)`, [orgId]);
    await run();
    await client.query('commit');
  };
  const createUser = async () => {
    const id = uuidv7();
    await client.query(`insert into auth."user" (id, name, email, "emailVerified") values ($1, 'Synthetic User', $2, true)`, [id, `${id}@example.invalid`]);
    return id;
  };
  const join = (orgId: string, userId: string, role: string) => client.query('insert into membership (org_id, user_id, role) values ($1, $2, $3)', [orgId, userId, role]);
  const grant = (userId: string, role: string, canExport: boolean) =>
    client.query('insert into program_role_grant (org_id, program_id, user_id, role, can_export_contacts) values ($1, $2, $3, $4, $5)', [ORG, PROGRAM, userId, role, canExport]);

  /** Gives people a conversion and, unless they are unattributed, the touch before it. */
  const convert = async (count: number, { goal = false, touch = null, externalIds }: { goal?: boolean; touch?: 'link' | 'utm' | null; externalIds?: readonly string[] }) => {
    const ids = Array.from({ length: count }, () => uuidv7());
    await client.query(
      `insert into subject (org_id, id, identity_namespace, external_subject_id, hmac_key_version, first_seen_program_id)
       select $1, s.id, $2, s.ext, 1, $3 from unnest($4::uuid[], $5::text[]) s(id, ext)`,
      [ORG, origin.config.identityNamespace, PROGRAM, ids, externalIds ?? ids.map((id) => `v1_${id.replaceAll('-', '').repeat(2)}`)],
    );
    if (touch) {
      await client.query(
        `insert into touch (org_id, id, program_id, subject_id, placement_ref_id, touch_type, touch_class, click_origin, carried_by, ref_integrity,
           registry_status, is_nurture, utm_json, arrived_at, bound_at)
         select $1, t.id, $2, t.subject_id, $5, $6, 'click', $7, 'url', $8, 'verified', false, $9, now() - interval '30 hours', now() - interval '30 hours'
         from unnest($3::uuid[], $4::uuid[]) t(id, subject_id)`,
        [
          ORG, PROGRAM, ids.map(() => uuidv7()), ids,
          ...(touch === 'link' ? [FLYER_LINK, 'click', 'edge_redirect', 'registry_bare', null] : [null, 'utm_only', 'none', 'utm_only', JSON.stringify({ source: 'flyer', medium: 'print' })]),
        ],
      );
    }
    for (const key of goal ? ['started', 'submitted'] : ['started']) {
      await client.query(
        `insert into conversion (org_id, id, program_id, subject_id, stage_id, entered_at, current_state)
         select $1, c.id, $2, c.subject_id, $3, now() - interval '20 hours', 'active' from unnest($4::uuid[], $5::uuid[]) c(id, subject_id)`,
        [ORG, PROGRAM, stage(key), ids.map(() => uuidv7()), ids],
      );
    }
  };

  const people: People = { owner: memberOf(tenants.hive), otherOwner: memberOf(tenants.nonHive), outreach: '', both: '' };
  try {
    await inOrg(ORG, async () => {
      people.outreach = await createUser();
      await join(ORG, people.outreach, 'marketer');
      await grant(people.outreach, 'outreach', true);
      people.both = await createUser();
      await join(ORG, people.both, 'analyst');
      await client.query(`update connection set status = 'active' where id = $1`, [CONNECTION]);

      for (const [clickOrigin, edge, arrivals, provenance] of [['edge_redirect', 100, 0, 'edge_measured'], ['origin_arrival', 0, 40, 'origin_measured']] as const) {
        await client.query(
          `insert into rollup_daily (org_id, id, program_id, day, source_bucket_id, placement_ref_id, click_origin, edge_clicks, origin_arrivals, provenance)
           values ($1, $2, $3, current_date, $4, $5, $6, $7, $8, $9)`,
          [ORG, uuidv7(), PROGRAM, FLYERS, FLYER_LINK, clickOrigin, edge, arrivals, provenance],
        );
      }
      await client.query(
        `insert into cost_entry (org_id, id, program_id, scope_kind, source_bucket_id, period_start, period_end, entry_kind, allocation_mode, cash_cents, labor_minutes, currency, provenance)
         values ($1, $2, $3, 'source_bucket', $4, current_date - 30, current_date + 30, 'actual', 'additive', 24000, 0, 'USD', 'client_supplied')`,
        [ORG, uuidv7(), PROGRAM, FLYERS],
      );
      await convert(20, { goal: true, touch: 'link' });
      await convert(20, { touch: 'link' });
      await convert(12, { goal: true, touch: 'utm' });
      await convert(30, { goal: true });
      // Two of the people at the origin are known here, with a source.
      await convert(2, { touch: 'link', externalIds: ['person-1', 'person-2'].map((id) => deriveExternalSubjectId(origin.keys.subject, origin.config.identityNamespace, id).externalSubjectId) });

      // The sibling program is a finished cycle: sealed, with one value that was withheld.
      const metric = (source: string, value: number | null) =>
        ({ program_id: SIBLING_PROGRAM, metric_key: 'conversions', dimensions: { source }, value, provenance: 'first_party' }) as const;
      const seal = createProvenanceFirewallPort().buildSealedRollup([metric('flyers', 42), metric('newsletter', null)]);
      await client.query(
        `insert into rollup_sealed (org_id, id, program_id, sealed_at, checksum_sha256, provenance, payload_json) values ($1, $2, $3, now(), $4, 'first_party', $5)`,
        [ORG, uuidv7(), SIBLING_PROGRAM, seal.checksum_sha256, JSON.stringify(seal)],
      );
    });
    await inOrg(OTHER_ORG, async () => {
      await join(OTHER_ORG, people.both, 'analyst');
    });
    return people;
  } finally {
    await client.end();
  }
}
