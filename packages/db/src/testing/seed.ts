import { v7 as uuidv7 } from 'uuid';
import type pg from 'pg';

/** Synthetic rows for one tenant: the smallest graph that satisfies every foreign key. */
export interface SeededTenant {
  orgId: string;
  slug: string;
  userId: string;
  programId: string;
  stageId: string;
  bucketId: string;
  destinationId: string;
  connectionId: string;
  placementId: string;
  refCode: string;
  subjectId: string;
}

export async function inTenant<T>(client: pg.PoolClient | pg.Client, orgId: string | null, fn: () => Promise<T>): Promise<T> {
  await client.query('begin');
  try {
    if (orgId !== null) await client.query(`select set_config('app.org_id', $1, true)`, [orgId]);
    const result = await fn();
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback');
    throw error;
  }
}

/** Runs as `migrator`: auth.user and shared hosts are outside what app roles may seed. */
export async function seedTenant(client: pg.Client, slug: string, refCode: string): Promise<SeededTenant> {
  const t: SeededTenant = {
    orgId: uuidv7(), slug, userId: uuidv7(), programId: uuidv7(), stageId: uuidv7(), bucketId: uuidv7(),
    destinationId: uuidv7(), connectionId: uuidv7(), placementId: uuidv7(), refCode, subjectId: uuidv7(),
  };
  const manifest = { supports_arrival_logging: true, supports_stage_progress: false };
  await inTenant(client, t.orgId, async () => {
    await client.query(`insert into auth."user" (id, name, email, "emailVerified") values ($1, 'Synthetic User', $2, true)`, [t.userId, `${slug}@example.invalid`]);
    await client.query(`insert into organization (id, slug, name) values ($1, $2, $2)`, [t.orgId, slug]);
    await client.query(
      `insert into program (org_id, id, slug, name, timezone, currency, audience_age_policy)
       values ($1, $2, 'spring', 'Spring', 'UTC', 'USD', 'adult_18_plus')`, [t.orgId, t.programId]);
    await client.query(
      `insert into program_stage (org_id, id, program_id, key, label, position, stage_kind, is_terminal, is_primary_goal,
         is_reversible, is_funnel_eligible, is_repeatable, is_decision_blind, supports_section_progress, entry_semantics)
       values ($1, $2, $3, 'signed_up', 'Signed up', 1, 'subject_conversion', true, true, true, true, false, false, false, 'first_entry_only')`,
      [t.orgId, t.stageId, t.programId]);
    await client.query(
      `insert into source_bucket (org_id, id, program_id, key, name, channel_group) values ($1, $2, $3, 'newsletter', 'Newsletter', 'Content')`,
      [t.orgId, t.bucketId, t.programId]);
    await client.query(
      `insert into destination (org_id, id, name, base_url, is_conversion_endpoint, approved_by)
       values ($1, $2, 'Origin', 'https://origin.example.invalid', true, $3)`, [t.orgId, t.destinationId, t.userId]);
    await client.query(
      `insert into connection (org_id, id, program_id, connector_type, display_name, capability_manifest_json, status)
       values ($1, $2, $3, 'webhook-generic', 'Origin', $4, 'active')`, [t.orgId, t.connectionId, t.programId, manifest]);
    await client.query(
      `insert into placement_ref (org_id, id, program_id, source_bucket_id, ref_code, label, is_universal_default, published_form, destination_id)
       values ($1, $2, $3, $4, $5, 'Default', true, 'direct', $6)`,
      [t.orgId, t.placementId, t.programId, t.bucketId, refCode, t.destinationId]);
    await client.query(
      `insert into subject (org_id, id, identity_namespace, external_subject_id, hmac_key_version, first_seen_program_id)
       values ($1, $2, 'origin', $3, 1, $4)`, [t.orgId, t.subjectId, `v1_${'0'.repeat(63)}1`, t.programId]);
  });
  return t;
}

export async function seedSharedHost(client: pg.Client, hostname: string): Promise<string> {
  const id = uuidv7();
  await client.query(`insert into host (id, org_id, hostname, is_shared, status) values ($1, null, $2, true, 'active')`, [id, hostname]);
  return id;
}

/** Resolves to the SQLSTATE and constraint of the failure, so tests assert the rule and not the wording. */
export async function pgFailure(promise: Promise<unknown>): Promise<{ code: string | undefined; constraint: string | undefined }> {
  try {
    await promise;
  } catch (error) {
    const { code, constraint } = error as { code?: string; constraint?: string };
    return { code, constraint };
  }
  return { code: undefined, constraint: undefined };
}
