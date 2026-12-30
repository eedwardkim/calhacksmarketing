import { isPgError } from '@waggle/db';
import { ApiError } from '../../../../lib/errors';

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
const CHECK_VIOLATION = '23514';

type Mapping = readonly [status: number, code: string, message: string];

/** Constraints and triggers of 0001 and 0002 that a valid-looking request can run into. */
const BY_CONSTRAINT: Record<string, Mapping> = {
  program_org_id_slug_key: [409, 'slug_taken', 'Another program already uses this slug.'],
  program_slug_immutable: [409, 'program_slug_immutable', 'The slug is fixed once a link is published or an event has arrived.'],
  program_mode_matrix: [422, 'cookie_mode_conflicts_with_privacy_mode', 'This cookie mode is not allowed with this privacy mode.'],
  program_under_18_forced_m0: [422, 'under_18_requires_m0', 'An under-18 audience requires privacy mode M0 with cookies off.'],
  enforce_review_window_mutex: [
    409, 'review_window_conflict', 'The review window cannot open while someone holds both reviewer and outreach access.',
  ],
  cost_entry_currency_matches_program: [422, 'currency_mismatch', 'Costs must use the currency of their program.'],
  uq_cost_entry_active: [409, 'cost_entry_conflict', 'Someone else just changed this cost. Reload and try again.'],
  uq_program_stage_primary_goal: [409, 'primary_goal_exists', 'This program already has a primary goal.'],
  source_bucket_key_not_computed: [422, 'computed_row_key', 'This key is reserved for a computed row.'],
  campaign_period: [422, 'invalid_period', 'The end must not be before the start.'],
  uq_placement_ref_universal_default: [409, 'universal_default_exists', 'This source bucket already has a default link.'],
  placement_ref_no_tags_on_default: [422, 'tags_forbidden_on_default', 'A default link cannot carry angle or format tags.'],
  placement_ref_tag_dimension: [422, 'tag_dimension_mismatch', 'Use an angle tag as angle and a format tag as format.'],
  placement_ref_published_form: [
    422, 'published_form_unavailable', 'The program has no active connection or short link that supports this link form.',
  ],
  short_binding_host_available: [422, 'host_unavailable', 'This short-link host is not available.'],
  // Must not reveal which tenant owns the code (V3 §2.1).
  uq_short_binding_host_code: [409, 'code_unavailable', 'Code unavailable on this host'],
};

/** Turns an expected database refusal into a client error. Anything else passes through and becomes a 500. */
export function translateDbError(error: unknown): unknown {
  for (const [sqlState, fallback] of FALLBACKS) {
    if (!isPgError(error, sqlState)) continue;
    const [status, code, message] = (error.constraint && BY_CONSTRAINT[error.constraint]) || fallback;
    return new ApiError(status, code, message);
  }
  return error;
}

const FALLBACKS: readonly (readonly [string, Mapping])[] = [
  [UNIQUE_VIOLATION, [409, 'already_exists', 'An item with this key already exists.']],
  [FOREIGN_KEY_VIOLATION, [422, 'invalid_reference', 'The request refers to an item that is not part of this program.']],
  [CHECK_VIOLATION, [422, 'constraint_violation', 'These values cannot be combined.']],
];

/** For deletes, where a foreign key violation means that something still depends on the row. */
export async function rejectIfInUse<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (isPgError(error, FOREIGN_KEY_VIOLATION)) {
      throw new ApiError(409, 'in_use', 'Other data still depends on this item, so it cannot be deleted.');
    }
    throw error;
  }
}
