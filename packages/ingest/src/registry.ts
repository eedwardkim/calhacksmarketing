import { createHash } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { KEY_RETENTION_DEFAULT_DAYS } from '@waggle/contracts/constants';
import type { WebEnv } from '@waggle/contracts/env';
import { decodeKey32 } from '@waggle/contracts/primitives';
import { type RegistrySnapshotBody, RegistrySnapshotBodySchema, type SignedRegistrySnapshot } from '@waggle/contracts/registry';
import { type Database, withTenantTx } from '@waggle/db';
import canonicalize from 'canonicalize';
import { type Kysely, sql } from 'kysely';
import { ProgramNotFoundError } from './errors';

// Signed registry snapshot of V3 §3.5.

export type RegistryEnv = Pick<WebEnv, 'REGISTRY_SIGNING_KID' | 'REGISTRY_SIGNING_PRIVATE_KEY_B64' | 'CLICK_REF_EDGE_KEYS_JSON'>;

/**
 * How long a retired ref stays listed. A signed ref and a cookie each live 60 days, one possibly started at
 * the end of the other's first use, so the specified minimum of 60 days would leave late visitors unmatched.
 */
const RETIRED_LISTED_DAYS = KEY_RETENTION_DEFAULT_DAYS;

export async function findProgramId(db: Kysely<Database>, orgId: string, programKey: string): Promise<string | null> {
  const program = await withTenantTx(db, orgId, (trx) =>
    trx.selectFrom('program').select('id').where('org_id', '=', orgId).where('slug', '=', programKey).executeTakeFirst(),
  );
  return program?.id ?? null;
}

export async function buildSignedSnapshot(
  deps: { db: Kysely<Database>; env: RegistryEnv; now?: () => Date },
  orgId: string,
  programKey: string,
): Promise<SignedRegistrySnapshot> {
  const issuedAt = (deps.now ?? (() => new Date()))();
  const placements = await withTenantTx(deps.db, orgId, async (trx) => {
    const program = await trx.selectFrom('program').select('id').where('org_id', '=', orgId).where('slug', '=', programKey).executeTakeFirst();
    if (!program) throw new ProgramNotFoundError();
    return trx
      .selectFrom('placement_ref')
      .select(['id', 'ref_code', 'is_nurture', 'version', 'retired_at'])
      .where('org_id', '=', orgId)
      .where('program_id', '=', program.id)
      .where((eb) =>
        eb.or([eb('retired_at', 'is', null), eb('retired_at', '>', sql<Date>`${issuedAt}::timestamptz - make_interval(days => ${RETIRED_LISTED_DAYS})`)]),
      )
      .orderBy('ref_code')
      .execute();
  });

  const active: RegistrySnapshotBody['active'] = [];
  const retired: RegistrySnapshotBody['retired'] = [];
  for (const { id, ref_code, is_nurture, version, retired_at } of placements) {
    if (retired_at === null) active.push({ ref_code, placement_ref_id: id, is_nurture, version });
    else retired.push({ ref_code, placement_ref_id: id, retired_at: retired_at.toISOString() });
  }
  const body = RegistrySnapshotBodySchema.parse({
    // Grows with every issue, so an origin can refuse to go back to an older snapshot.
    snapshot_version: Math.floor(issuedAt.getTime() / 1000),
    program_key: programKey,
    org_id: orgId.toLowerCase(),
    issued_at: issuedAt.toISOString(),
    signing_kid: deps.env.REGISTRY_SIGNING_KID,
    active,
    retired,
    edge_verify_keys: edgeVerifyKeys(deps.env, orgId, issuedAt),
  } satisfies RegistrySnapshotBody);
  const signature = ed25519.sign(jcsBytes(body), decodeKey32(deps.env.REGISTRY_SIGNING_PRIVATE_KEY_B64));
  return { ...body, signature: Buffer.from(signature).toString('base64') };
}

/** Only the keys of this organization, and only those a visitor can still arrive with. */
function edgeVerifyKeys(env: RegistryEnv, orgId: string, now: Date): RegistrySnapshotBody['edge_verify_keys'] {
  const ring = env.CLICK_REF_EDGE_KEYS_JSON[orgId.toLowerCase()];
  return Object.entries(ring?.keys ?? {})
    .map(([kid, entry]) => ({ kid: Number(kid), key_b64: entry.key_b64, valid_from: entry.valid_from, verify_until: entry.verify_until }))
    .filter((key) => key.verify_until === null || Date.parse(key.verify_until) > now.getTime())
    .sort((a, b) => a.kid - b.kid);
}

/** Covers what an origin acts on. The version, issue time and signature change without any news. */
export function registrySnapshotEtag(snapshot: SignedRegistrySnapshot): string {
  const { snapshot_version: _version, issued_at: _issuedAt, signature: _signature, ...content } = snapshot;
  return `"${createHash('sha256').update(jcsBytes(content)).digest('hex')}"`;
}

/** If-None-Match of RFC 9110: a list, `*`, and weak tags that match their strong form. */
export function matchesEtag(ifNoneMatch: string | null, etag: string): boolean {
  if (ifNoneMatch === null) return false;
  return ifNoneMatch.split(',').some((candidate) => {
    const tag = candidate.trim();
    return tag === '*' || tag.replace(/^W\//, '') === etag;
  });
}

function jcsBytes(value: unknown): Uint8Array {
  const text = canonicalize(value);
  if (text === undefined) throw new TypeError('value has no canonical JSON form');
  return Buffer.from(text, 'utf8');
}
