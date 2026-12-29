import type { HmacKeyring } from '@waggle/contracts/env';
import { CLOCK_SKEW_MAX_S, UNKNOWN_NEW_DAILY_CAP } from '@waggle/contracts/constants';
import type { ClickOrigin, ReasonCode, RefIntegrity } from '@waggle/contracts/enums';
import { decodeKey32 } from '@waggle/contracts/primitives';
import { isValidRef7, normalizeBareRef7, type SignedRefErrorCode, verifySignedRef } from '@waggle/contracts/ref-codec';
import type { TenantTx } from '@waggle/db';
import { sql } from 'kysely';
import type { BatchScope } from './scope';
import type { RollupPlacement } from './rollups';

/** Replaces the code of unknown refs once a program has seen its daily number of distinct ones (V3 §3.4). */
export const UNKNOWN_OVERFLOW_REF = '__unknown_overflow__';

export interface Placement extends RollupPlacement {
  isNurture: boolean;
}

export interface ResolvedRef {
  /** Canonical spelling of what was presented: the 44-character signed ref or the bare ref7. */
  ref: string;
  ref7: string;
  clickId: string | null;
  integrity: Exclude<RefIntegrity, 'utm_only'>;
  /** Where the click was measured, which only a signature can prove. */
  clickOrigin: ClickOrigin;
  /** Null when this program has no such placement. */
  placement: Placement | null;
  linkVersionId: string | null;
  isNurture: boolean;
  /** The ref carries a nurture flag that contradicts the placement. The placement wins. */
  nurtureMismatch: boolean;
}

export type RefResolution = { ok: true; ref: ResolvedRef } | { ok: false; reason: Exclude<ReasonCode, 'ok' | 'duplicate_event'> };

const SIGNED_REF_REASONS = {
  malformed: 'invalid_ref_format',
  bad_checksum: 'invalid_ref_format',
  non_zero_pad_bits: 'invalid_ref_format',
  invalid_mint_source: 'invalid_ref_format',
  unsupported_ref_version: 'unsupported_ref_version',
  unknown_kid: 'invalid_ref_sig',
  bad_mac: 'invalid_ref_sig',
  source_mismatch: 'invalid_ref_sig',
  future_timestamp: 'future_timestamp',
  expired: 'expired_ref',
} as const satisfies Record<SignedRefErrorCode, ReasonCode>;

export function isSigned(integrity: RefIntegrity): boolean {
  return integrity === 'signed_click' || integrity === 'origin_signed';
}

/**
 * Settles a ref authoritatively: signature, expiry, retirement and placement. Signatures and expiry are
 * judged at `occurredAt`, so an event that is delivered late is not rejected for the delay.
 */
export async function resolveRef(
  trx: TenantTx,
  scope: Pick<BatchScope, 'orgId' | 'program' | 'env'>,
  raw: string,
  at: { occurredAt: string; arrivedAt: string },
): Promise<RefResolution> {
  const parsed = raw.includes('.') ? parseSigned(scope, raw, at.occurredAt) : parseBare(scope, raw, at.arrivedAt);
  if (!parsed.ok) return parsed;
  const { effectiveAt, nurtureFlag, ...identity } = parsed.ref;

  const { rows } = await sql<{
    id: string; source_bucket_id: string; campaign_id: string | null; is_nurture: boolean; is_retired: boolean; link_version_id: string | null;
  }>`
    select p.id, p.source_bucket_id, p.campaign_id, p.is_nurture,
      (p.retired_at is not null and p.retired_at <= ${effectiveAt}::timestamptz) as is_retired,
      (select v.id from link_version v
        where v.org_id = p.org_id and v.placement_ref_id = p.id and v.effective_from <= ${effectiveAt}::timestamptz
        order by v.effective_from desc, v.version desc limit 1) as link_version_id
    from placement_ref p
    where p.org_id = ${scope.orgId} and p.program_id = ${scope.program.id} and p.ref_code = ${identity.ref7}
  `.execute(trx);
  const row = rows[0];
  if (row?.is_retired) return { ok: false, reason: 'retired_ref' };
  return {
    ok: true,
    ref: {
      ...identity,
      placement: row
        ? { id: row.id, sourceBucketId: row.source_bucket_id, campaignId: row.campaign_id, isNurture: row.is_nurture }
        : null,
      linkVersionId: row?.link_version_id ?? null,
      isNurture: row?.is_nurture ?? nurtureFlag ?? false,
      nurtureMismatch: row !== undefined && nurtureFlag !== null && nurtureFlag !== row.is_nurture,
    },
  };
}

/** The registry decides whether a placement is nurture (V3 §3.4). A different claim points at a stale snapshot. */
export function disagreesOnNurture(ref: ResolvedRef, claimed: boolean | undefined): boolean {
  return ref.nurtureMismatch || (ref.placement !== null && claimed !== undefined && claimed !== ref.isNurture);
}

interface ParsedRef extends Pick<ResolvedRef, 'ref' | 'ref7' | 'clickId' | 'integrity' | 'clickOrigin'> {
  /** Mint time of a signed ref, arrival of a bare one. Decides retirement and the link version. */
  effectiveAt: string;
  nurtureFlag: boolean | null;
}
type ParseResult = { ok: true; ref: ParsedRef } | Extract<RefResolution, { ok: false }>;

function parseSigned(scope: Pick<BatchScope, 'orgId' | 'env'>, raw: string, occurredAt: string): ParseResult {
  const atMs = Date.parse(occurredAt);
  const orgId = scope.orgId.toLowerCase();
  const rings = { edge: scope.env.CLICK_REF_EDGE_KEYS_JSON, origin: scope.env.CLICK_REF_ORIGIN_KEYS_JSON };
  const result = verifySignedRef(raw, {
    orgId,
    resolveKey: (mintSource, kid) => verificationKey(rings[mintSource][orgId], kid, atMs),
    nowUnix: Math.floor(atMs / 1000),
  });
  if (!result.ok) return { ok: false, reason: SIGNED_REF_REASONS[result.code] };
  const isEdge = result.mintSource === 'edge';
  return {
    ok: true,
    ref: {
      ref: raw,
      ref7: result.ref7,
      clickId: result.clickId,
      integrity: isEdge ? 'signed_click' : 'origin_signed',
      clickOrigin: isEdge ? 'edge_redirect' : 'origin_arrival',
      effectiveAt: new Date(result.mintedAtUnix * 1000).toISOString(),
      nurtureFlag: result.isNurture,
    },
  };
}

function parseBare(scope: Pick<BatchScope, 'program'>, raw: string, arrivedAt: string): ParseResult {
  const ref7 = normalizeBareRef7(raw);
  if (ref7 === null || !isValidRef7(ref7)) return { ok: false, reason: 'invalid_ref_format' };
  if (!scope.program.allowBareFallback) return { ok: false, reason: 'bare_ref_disabled' };
  return {
    ok: true,
    ref: { ref: ref7, ref7, clickId: null, integrity: 'registry_bare', clickOrigin: 'none', effectiveAt: arrivedAt, nurtureFlag: null },
  };
}

function verificationKey(ring: HmacKeyring | undefined, kid: number, atMs: number): Uint8Array | null {
  const entry = ring?.keys[String(kid)];
  if (!entry || Date.parse(entry.valid_from) > atMs + CLOCK_SKEW_MAX_S * 1000) return null;
  if (entry.verify_until !== null && Date.parse(entry.verify_until) < atMs) return null;
  return decodeKey32(entry.key_b64);
}

/**
 * The code to store for a bare ref that no placement matches. Anyone can type one, so only the first
 * UNKNOWN_NEW_DAILY_CAP distinct codes per program and UTC day keep their own name.
 */
export async function admitUnknownRef(trx: TenantTx, scope: Pick<BatchScope, 'orgId' | 'program'>, ref7: string, occurredAt: string): Promise<string> {
  const bucketKey = `unknown_new:${scope.program.id}`;
  const windowStart = sql`date_trunc('day', ${occurredAt}::timestamptz, 'UTC')`;
  // Late events still need their window, so the rows are kept from now on.
  const expiresAt = sql`greatest(${windowStart}, now()) + interval '2 days'`;

  const code = await sql`
    insert into rate_limit_bucket (org_id, bucket_key, window_start, count, expires_at)
    values (${scope.orgId}, ${`${bucketKey}:${ref7}`}, ${windowStart}, 1, ${expiresAt})
    on conflict do nothing
  `.execute(trx);
  if (code.numAffectedRows === 0n) return ref7;

  const counter = await sql`
    insert into rate_limit_bucket (org_id, bucket_key, window_start, count, expires_at)
    values (${scope.orgId}, ${bucketKey}, ${windowStart}, 1, ${expiresAt})
    on conflict (org_id, bucket_key, window_start) do update set count = rate_limit_bucket.count + 1
      where rate_limit_bucket.count < ${UNKNOWN_NEW_DAILY_CAP}
  `.execute(trx);
  if (counter.numAffectedRows === 1n) return ref7;

  await sql`
    delete from rate_limit_bucket
    where org_id = ${scope.orgId} and bucket_key = ${`${bucketKey}:${ref7}`} and window_start = ${windowStart}
  `.execute(trx);
  return UNKNOWN_OVERFLOW_REF;
}
