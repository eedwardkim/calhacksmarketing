import { REF_CODE_MAX_RETRIES } from '@waggle/contracts/constants';
import { type PublishedForm, PublishedFormSchema } from '@waggle/contracts/enums';
import { generateRef7 } from '@waggle/contracts/ref-codec';
import { type Database, isPgError, type TenantTx, withSavepoint } from '@waggle/db';
import { type Selectable, sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { ApiError } from '../../../lib/errors';
import { type Actor, writeAudit } from '../programs/_shared/access';
import { programSupports } from '../programs/_shared/capabilities';
import { IdSchema, LabelSchema } from '../programs/_shared/fields';
import { conflict, notFound, unprocessable } from '../programs/_shared/http';
import { completeSchedule, destinationUnavailable, type DestinationRow, resolveUrl, type Schedule, type ScheduleInput, ScheduleInputSchema } from './schedule';

type PlacementRow = Selectable<Database['placement_ref']>;

const targetShape = {
  destination_id: IdSchema,
  published_form: PublishedFormSchema,
  /** Defaults to the organization's host. A direct-only link stores neither this nor the schedule. */
  host_id: IdSchema.nullable().optional(),
  schedule_json: ScheduleInputSchema.nullable().optional(),
};
const optionalShape = {
  /** Left out: the bucket's default campaign. Null: none. */
  campaign_id: IdSchema.nullable().optional(),
  angle_tag_id: IdSchema.nullable().optional(),
  format_tag_id: IdSchema.nullable().optional(),
  is_nurture: z.boolean().optional(),
  /** Typed by a person and always shown as unverified. */
  manual_note: z.string().trim().max(2000).nullable().optional(),
};
export const newPlacementShape = {
  program_id: IdSchema,
  source_bucket_id: IdSchema,
  label: LabelSchema,
  parent_placement_id: IdSchema.nullable().optional(),
  ...targetShape,
  ...optionalShape,
};
export type NewPlacement = z.infer<z.ZodObject<typeof newPlacementShape>> & { is_universal_default: boolean };

/** ref_code, program and bucket are missing on purpose: printed codes and past credit depend on them. */
export const PatchPlacementSchema = z.strictObject({ label: LabelSchema, ...targetShape, ...optionalShape }).partial();
type PatchPlacement = z.infer<typeof PatchPlacementSchema>;

const needsBinding = (form: PublishedForm) => form !== 'direct';
const needsArrivalLogging = (form: PublishedForm) => form !== 'wrapped';

// --- Create

/**
 * Creates a placement with everything its published form promises: the canonical short binding, when
 * there is one, and link version 1. There is no draft state, and the deferred trigger enforce_published_form
 * would refuse a wrapped placement without its binding at commit.
 */
export async function createPlacement(trx: TenantTx, actor: Actor, input: NewPlacement): Promise<string> {
  const { orgId } = actor;
  const bucket = await trx
    .selectFrom('source_bucket as b')
    .leftJoin('campaign as c', (join) => join.onRef('c.org_id', '=', 'b.org_id').onRef('c.id', '=', 'b.default_campaign_id').on('c.status', '=', 'active'))
    .select(['b.id', 'b.is_nurture_default', 'c.id as default_campaign_id'])
    .where('b.org_id', '=', orgId)
    .where('b.program_id', '=', input.program_id)
    .where('b.id', '=', input.source_bucket_id)
    .executeTakeFirst();
  if (!bucket) throw unprocessable('invalid_reference', 'The request refers to an item that is not part of this program.');

  await assertTagsUsable(trx, orgId, input.is_universal_default, input);
  if (input.campaign_id) await assertCampaignActive(trx, orgId, input.campaign_id);
  if (input.parent_placement_id) await assertParent(trx, orgId, input, input.parent_placement_id);
  if (!needsBinding(input.published_form)) await assertUnusedTargetKnown(trx, orgId, input);
  const target = await prepareTarget(trx, orgId, input.program_id, input, { newBinding: needsBinding(input.published_form), newDirect: true });

  const placement = {
    org_id: orgId,
    id: uuidv7(),
    program_id: input.program_id,
    source_bucket_id: bucket.id,
    campaign_id: input.campaign_id === undefined ? bucket.default_campaign_id : input.campaign_id,
    label: input.label,
    is_universal_default: input.is_universal_default,
    parent_placement_id: input.parent_placement_id ?? null,
    angle_tag_id: input.angle_tag_id ?? null,
    format_tag_id: input.format_tag_id ?? null,
    published_form: input.published_form,
    is_nurture: input.is_nurture ?? bucket.is_nurture_default,
    destination_id: input.destination_id,
    manual_note: input.manual_note || null,
  };
  await insertWithFreshCode(trx, async (refCode) => {
    await trx.insertInto('placement_ref').values({ ...placement, ref_code: refCode }).execute();
    if (target.binding) await insertBinding(trx, orgId, placement.id, refCode, target.binding);
  });
  await appendLinkVersion(trx, { ...placement, version: 1 }, target.destinationUrl);
  return placement.id;
}

/**
 * Codes are random, so a collision with an existing one, possibly another tenant's on a shared host, is
 * expected now and then. The savepoint keeps the transaction usable: 23505 would otherwise abort it (25P02).
 */
async function insertWithFreshCode(trx: TenantTx, insert: (refCode: string) => Promise<void>): Promise<void> {
  for (let retries = 0; retries <= REF_CODE_MAX_RETRIES; retries++) {
    const refCode = generateRef7();
    try {
      await withSavepoint(trx, 'sp_publish', () => insert(refCode));
      return;
    } catch (error) {
      if (!isCodeCollision(error)) throw error;
      console.warn('[links] ref_code collision, retrying with another code');
    }
  }
  console.error(`[links] no free ref_code after ${REF_CODE_MAX_RETRIES} retries`);
  throw new ApiError(503, 'ref_code_unavailable', 'No free link code was found. Try again.');
}

const isCodeCollision = (error: unknown) =>
  isPgError(error, '23505', 'placement_ref_org_id_ref_code_key') || isPgError(error, '23505', 'uq_short_binding_host_code');

interface PreparedBinding {
  hostId: string;
  schedule: Schedule;
}

function insertBinding(trx: TenantTx, orgId: string, placementId: string, refCode: string, binding: PreparedBinding) {
  return trx
    .insertInto('short_binding')
    .values({
      id: uuidv7(),
      host_id: binding.hostId,
      code: refCode,
      code_kind: 'canonical',
      org_id: orgId,
      placement_ref_id: placementId,
      schedule_json: binding.schedule,
    })
    .execute();
}

// --- Change

/**
 * Applies an edit. Whatever changes where a click goes or what it counts for makes a new version: the old
 * link_version is closed, never rewritten, so past touches keep the meaning they had (V3 §2.1).
 */
export async function updatePlacement(trx: TenantTx, actor: Actor, id: string, patch: PatchPlacement): Promise<void> {
  const { orgId } = actor;
  const before = await lockPlacement(trx, orgId, id);
  if (before.status === 'retired') throw conflict('link_retired', 'A retired link cannot be changed.');

  const { host_id, schedule_json, ...columns } = patch;
  if (columns.manual_note === '') columns.manual_note = null;
  const after = { ...before, ...columns };
  if (columns.angle_tag_id || columns.format_tag_id) await assertTagsUsable(trx, orgId, before.is_universal_default, columns);
  if (columns.campaign_id) await assertCampaignActive(trx, orgId, columns.campaign_id);

  const current = await activeCanonicalBinding(trx, orgId, id);
  if (current && host_id && host_id !== current.host_id && needsBinding(after.published_form)) {
    // People have already printed and shared the old address.
    throw conflict('host_fixed', 'A published short link stays on its host.');
  }
  const wrapped = needsBinding(after.published_form);
  if (!wrapped) await assertUnusedTargetKnown(trx, orgId, patch);
  const moved = after.destination_id !== before.destination_id;
  if (wrapped && current && moved && !schedule_json) {
    throw unprocessable('schedule_required', 'Send the new schedule together with the new destination.');
  }
  if (wrapped && current && schedule_json === null) throw scheduleRequired();

  const formChanged = after.published_form !== before.published_form;
  const targetChanged = moved || formChanged || (wrapped && Boolean(schedule_json));
  const changesVersion =
    targetChanged ||
    after.campaign_id !== before.campaign_id ||
    after.angle_tag_id !== before.angle_tag_id ||
    after.format_tag_id !== before.format_tag_id ||
    after.is_nurture !== before.is_nurture;
  const version = changesVersion ? await nextVersion(trx, before) : before.version;
  await trx.updateTable('placement_ref').set({ ...columns, version }).where('org_id', '=', orgId).where('id', '=', id).execute();
  if (!changesVersion) return;

  // An edit that leaves the target alone keeps its URL, even if the destination has been retired since.
  const keptUrl = targetChanged ? undefined : await lastDestinationUrl(trx, orgId, id);
  const target =
    keptUrl === undefined
      ? await prepareTarget(
          trx, orgId, before.program_id,
          { ...after, host_id: host_id ?? current?.host_id, schedule_json: schedule_json ?? (current?.schedule_json as ScheduleInput | undefined) },
          { newBinding: wrapped && !current, newDirect: needsArrivalLogging(after.published_form) && !needsArrivalLogging(before.published_form) },
        )
      : { destinationUrl: keptUrl, binding: null };

  if (!wrapped) await retireBindings(trx, orgId, id);
  else if (current) await bumpBindings(trx, orgId, id, current.id, schedule_json ? target.binding?.schedule : undefined);
  else if (target.binding) await bindExistingCode(trx, orgId, before, target.binding);
  await closeLinkVersion(trx, orgId, id);
  await appendLinkVersion(trx, { ...after, version }, target.destinationUrl);
}

/**
 * Retiring is final. The row, its code and its history stay, so the code can never come to mean something else.
 * The edge still serves the bindings that were active: the caller has to publish them once this is committed.
 */
export async function retirePlacement(trx: TenantTx, actor: Actor, id: string): Promise<{ hadActiveBindings: boolean }> {
  const { orgId } = actor;
  const before = await lockPlacement(trx, orgId, id);
  if (before.status === 'retired') return { hadActiveBindings: false };
  await trx
    .updateTable('placement_ref')
    .set({ status: 'retired', retired_at: sql<Date>`now()`, version: await nextVersion(trx, before) })
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .execute();
  const retired = await retireBindings(trx, orgId, id);
  await closeLinkVersion(trx, orgId, id);
  await writeAudit(trx, actor, {
    action: 'link.retired', target_type: 'placement_ref', target_id: id, metadata: { program_id: before.program_id, ref_code: before.ref_code },
  });
  return { hadActiveBindings: retired > 0 };
}

function lockPlacement(trx: TenantTx, orgId: string, id: string): Promise<PlacementRow> {
  return trx.selectFrom('placement_ref').selectAll().where('org_id', '=', orgId).where('id', '=', id).forUpdate().executeTakeFirstOrThrow(notFound);
}

function activeCanonicalBinding(trx: TenantTx, orgId: string, placementId: string) {
  return trx
    .selectFrom('short_binding')
    .select(['id', 'host_id', 'schedule_json'])
    .where('org_id', '=', orgId)
    .where('placement_ref_id', '=', placementId)
    .where('code_kind', '=', 'canonical')
    .where('status', '=', 'active')
    .orderBy('id')
    .limit(1)
    .executeTakeFirst();
}

/** Every active binding gets a new version, because the edge ignores a publish that does not raise it (V3 §3.5). */
async function bumpBindings(trx: TenantTx, orgId: string, placementId: string, canonicalId: string, schedule: Schedule | undefined): Promise<void> {
  await trx
    .updateTable('short_binding')
    .set((eb) => ({ version: eb('version', '+', 1) }))
    .where('org_id', '=', orgId)
    .where('placement_ref_id', '=', placementId)
    .where('status', '=', 'active')
    .execute();
  if (schedule) {
    await trx.updateTable('short_binding').set({ schedule_json: schedule }).where('org_id', '=', orgId).where('id', '=', canonicalId).execute();
  }
}

/** Returns how many bindings were active until now. */
async function retireBindings(trx: TenantTx, orgId: string, placementId: string): Promise<number> {
  const retired = await trx
    .updateTable('short_binding')
    .set((eb) => ({ status: 'retired' as const, version: eb('version', '+', 1) }))
    .where('org_id', '=', orgId)
    .where('placement_ref_id', '=', placementId)
    .where('status', '=', 'active')
    .returning('id')
    .execute();
  return retired.length;
}

/** The code is already in use elsewhere, so unlike in createPlacement a collision cannot be retried. */
async function bindExistingCode(trx: TenantTx, orgId: string, placement: PlacementRow, binding: PreparedBinding): Promise<void> {
  const revived = await trx
    .updateTable('short_binding')
    .set((eb) => ({ status: 'active' as const, schedule_json: JSON.stringify(binding.schedule), version: eb('version', '+', 1) }))
    .where('org_id', '=', orgId)
    .where('placement_ref_id', '=', placement.id)
    .where('host_id', '=', binding.hostId)
    .where('code', '=', placement.ref_code)
    .returning('id')
    .execute();
  if (revived.length === 0) await insertBinding(trx, orgId, placement.id, placement.ref_code, binding);
}

// --- Versions

async function nextVersion(trx: TenantTx, placement: PlacementRow): Promise<number> {
  const last = await trx
    .selectFrom('link_version')
    .select((eb) => eb.fn.max('version').as('version'))
    .where('org_id', '=', placement.org_id)
    .where('placement_ref_id', '=', placement.id)
    .executeTakeFirst();
  return Math.max(placement.version, last?.version ?? 0) + 1;
}

async function lastDestinationUrl(trx: TenantTx, orgId: string, placementId: string): Promise<string | undefined> {
  const last = await trx
    .selectFrom('link_version')
    .select('destination_url')
    .where('org_id', '=', orgId)
    .where('placement_ref_id', '=', placementId)
    .orderBy('version', 'desc')
    .limit(1)
    .executeTakeFirst();
  return last?.destination_url;
}

/** Closes the open version exactly once. greatest() keeps the period valid if the clock was set back. */
async function closeLinkVersion(trx: TenantTx, orgId: string, placementId: string): Promise<void> {
  await trx
    .updateTable('link_version')
    .set({ effective_to: sql<Date>`greatest(now(), effective_from)` })
    .where('org_id', '=', orgId)
    .where('placement_ref_id', '=', placementId)
    .where('effective_to', 'is', null)
    .execute();
}

type VersionedPlacement = Pick<
  PlacementRow, 'org_id' | 'id' | 'version' | 'campaign_id' | 'source_bucket_id' | 'angle_tag_id' | 'format_tag_id'
>;

async function appendLinkVersion(trx: TenantTx, placement: VersionedPlacement, destinationUrl: string): Promise<void> {
  const tagSlug = (id: string | null) => sql<string | null>`(select slug from program_tag where org_id = ${placement.org_id} and id = ${id}::uuid)`;
  await trx
    .insertInto('link_version')
    .values({
      org_id: placement.org_id,
      id: uuidv7(),
      placement_ref_id: placement.id,
      version: placement.version,
      destination_url: destinationUrl,
      campaign_id: placement.campaign_id,
      source_bucket_id: placement.source_bucket_id,
      angle_tag_key: tagSlug(placement.angle_tag_id),
      format_tag_key: tagSlug(placement.format_tag_id),
      // Starts where the previous version ended, so no arrival falls between two versions.
      effective_from: sql<Date>`coalesce((
        select max(effective_to) from link_version where org_id = ${placement.org_id} and placement_ref_id = ${placement.id}), now())`,
    })
    .execute();
}

// --- Preconditions (V3 §2.1)

interface TargetInput {
  published_form: PublishedForm;
  destination_id: string;
  host_id?: string | null | undefined;
  schedule_json?: ScheduleInput | null | undefined;
}

const scheduleRequired = () => unprocessable('schedule_required', 'A short link needs a schedule.');

/** Capabilities and the host are checked when a form is first published; later edits rely on the database triggers. */
async function prepareTarget(
  trx: TenantTx,
  orgId: string,
  programId: string,
  input: TargetInput,
  check: { newBinding: boolean; newDirect: boolean },
): Promise<{ destinationUrl: string; binding: PreparedBinding | null }> {
  const wrapped = needsBinding(input.published_form);
  let hostId = input.host_id ?? null;
  if (check.newBinding) {
    hostId = await resolveHost(trx, orgId, hostId);
    if (!input.schedule_json) throw scheduleRequired();
    if (!(await programSupports(trx, orgId, programId, 'supports_edge_wrap'))) {
      throw unprocessable('edge_wrap_unsupported', 'This program has no active connection that supports short links.');
    }
  }
  if (check.newDirect && needsArrivalLogging(input.published_form) && !(await programSupports(trx, orgId, programId, 'supports_arrival_logging'))) {
    throw unprocessable('arrival_logging_unsupported', 'This program has no active connection that logs arrivals.');
  }

  const scheduleInput = wrapped ? (input.schedule_json ?? null) : null;
  const destinations = await loadDestinations(trx, orgId, [
    input.destination_id,
    ...Object.values(scheduleInput ?? {}).map((entry) => entry.destination_id),
  ]);
  const own = destinations.get(input.destination_id);
  if (!own) throw destinationUnavailable();
  if (!scheduleInput || hostId === null) return { destinationUrl: resolveUrl(own, null), binding: null };

  const schedule = completeSchedule(scheduleInput, own.id, destinations);
  const program = await trx.selectFrom('program').select('current_state').where('org_id', '=', orgId).where('id', '=', programId).executeTakeFirstOrThrow(notFound);
  const now = schedule[program.current_state];
  return { destinationUrl: resolveUrl(destinations.get(now.destination_id) ?? own, now.path_override), binding: { hostId, schedule } };
}

async function resolveHost(trx: TenantTx, orgId: string, requested: string | null): Promise<string> {
  const organization = await trx.selectFrom('organization').select('default_host_id').where('id', '=', orgId).executeTakeFirst();
  const hostId = requested ?? organization?.default_host_id ?? null;
  if (hostId === null) throw unprocessable('host_required', 'Choose a host for the short link: the organization has no default host.');
  // RLS shows shared hosts and the organization's own, so a foreign host looks like a missing one.
  const host = await trx.selectFrom('host').select('id').where('id', '=', hostId).where('status', '=', 'active').executeTakeFirst();
  if (!host) throw unprocessable('host_unavailable', 'This short-link host is not available.');
  return host.id;
}

/** A direct link has no use for a host or a schedule, but an id that is not the tenant's own is refused all the same. */
async function assertUnusedTargetKnown(trx: TenantTx, orgId: string, input: Pick<TargetInput, 'host_id' | 'schedule_json'>): Promise<void> {
  if (input.host_id) await resolveHost(trx, orgId, input.host_id);
  const ids = new Set(Object.values(input.schedule_json ?? {}).map((entry) => entry.destination_id));
  if (ids.size > 0 && (await loadDestinations(trx, orgId, [...ids])).size !== ids.size) throw destinationUnavailable();
}

async function loadDestinations(trx: TenantTx, orgId: string, ids: string[]): Promise<Map<string, DestinationRow>> {
  const rows = await trx
    .selectFrom('destination')
    .select(['id', 'base_url', 'allowed_path_prefixes', 'landing_url_pattern', 'arrival_url_pattern'])
    .where('org_id', '=', orgId)
    .where('status', '=', 'active')
    .where('id', 'in', [...new Set(ids)])
    .execute();
  return new Map(rows.map((row) => [row.id, row]));
}

async function assertTagsUsable(
  trx: TenantTx,
  orgId: string,
  isUniversalDefault: boolean,
  tags: { angle_tag_id?: string | null | undefined; format_tag_id?: string | null | undefined },
): Promise<void> {
  const ids = [tags.angle_tag_id, tags.format_tag_id].filter((id) => id !== null && id !== undefined);
  if (ids.length === 0) return;
  if (isUniversalDefault) throw unprocessable('tags_forbidden_on_default', 'A default link cannot carry angle or format tags.');
  const active = await trx
    .selectFrom('program_tag')
    .select('id')
    .where('org_id', '=', orgId)
    .where('id', 'in', ids)
    .where('status', '=', 'active')
    .execute();
  // The program and the dimension are left to the foreign key and enforce_placement_tag_dimensions.
  if (active.length !== new Set(ids).size) throw unprocessable('tag_unavailable', 'This tag does not exist or is deprecated.');
}

async function assertCampaignActive(trx: TenantTx, orgId: string, id: string): Promise<void> {
  const row = await trx.selectFrom('campaign').select('id').where('org_id', '=', orgId).where('id', '=', id).where('status', '=', 'active').executeTakeFirst();
  if (!row) throw unprocessable('campaign_unavailable', 'This campaign does not exist or is retired.');
}

async function assertParent(trx: TenantTx, orgId: string, input: NewPlacement, parentId: string): Promise<void> {
  const parent = await trx
    .selectFrom('placement_ref')
    .select('id')
    .where('org_id', '=', orgId)
    .where('source_bucket_id', '=', input.source_bucket_id)
    .where('id', '=', parentId)
    .where('status', '=', 'active')
    .executeTakeFirst();
  if (!parent || input.is_universal_default) {
    throw unprocessable('invalid_parent', 'A sub-link needs an active parent in the same source bucket and cannot be the default.');
  }
}

// --- Read

export async function loadPlacements(trx: TenantTx, orgId: string, filter: { programId: string } | { id: string }) {
  const placements = await trx
    .selectFrom('placement_ref')
    .selectAll()
    .where('org_id', '=', orgId)
    .where((eb) => ('id' in filter ? eb('id', '=', filter.id) : eb('program_id', '=', filter.programId)))
    .orderBy('label')
    .orderBy('id')
    .execute();
  if (placements.length === 0) return [];
  const bindings = await trx
    .selectFrom('short_binding as b')
    .innerJoin('host as h', 'h.id', 'b.host_id')
    .select(['b.id', 'b.placement_ref_id', 'b.host_id', 'h.hostname', 'b.code', 'b.code_kind', 'b.status', 'b.schedule_json', 'b.version'])
    .where('b.org_id', '=', orgId)
    .where('b.placement_ref_id', 'in', placements.map((placement) => placement.id))
    .orderBy('b.id')
    .execute();
  return placements.map(({ org_id: _orgId, retired_at, ...placement }) => ({
    ...placement,
    retired_at: retired_at?.toISOString() ?? null,
    bindings: bindings
      .filter((binding) => binding.placement_ref_id === placement.id)
      .map(({ placement_ref_id: _placementId, hostname, ...binding }) => ({ ...binding, short_url: `https://${hostname}/${binding.code}` })),
  }));
}
