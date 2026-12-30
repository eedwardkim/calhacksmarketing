import { BANNED_SOURCE_BUCKET_KEYS } from '@waggle/contracts/constants';
import { IncompleteRequestDtoSchema, ReminderRequestDtoSchema } from '@waggle/contracts/dtos';
import { hasControlChar, UuidSchema } from '@waggle/contracts/primitives';
import { z } from 'zod';
import { ApiError } from '../../../lib/errors';
import { readBody } from '../programs/_shared/http';

// What the browser sends (V3 §4.3). Strict wrappers around the origin DTOs: the extra fields stay here.

const programId = UuidSchema.transform((id) => id.toLowerCase());

/** Null selects the Unattributed residual. Its name is not a bucket key, and neither are those of the other computed rows. */
const sourceBucketKey = z
  .string()
  .min(1)
  .max(128)
  .refine((key) => !(BANNED_SOURCE_BUCKET_KEYS as readonly string[]).includes(key.trim().toLowerCase().replace(/-/g, '_')))
  .nullable()
  .optional();

const queryShape = { program_id: programId, source_bucket_key: sourceBucketKey, ...IncompleteRequestDtoSchema.shape };

export const EXPORT_REASON_MIN = 10;
const EXPORT_REASON_MAX = 500;
/** The same test as the audit log, which can never be erased and therefore refuses contact data. */
const EMAIL_LIKE = /[^\s@"'<>(),;:]+@[^\s@"'<>(),;:]+/;

export const IncompleteQuerySchema = z.strictObject(queryShape);
export type IncompleteQuery = z.infer<typeof IncompleteQuerySchema>;

export const IncompleteExportSchema = z.strictObject({
  ...queryShape,
  reason: z.string().trim().min(EXPORT_REASON_MIN).max(EXPORT_REASON_MAX).refine((text) => !hasControlChar(text) && !EMAIL_LIKE.test(text)),
});
export type IncompleteExport = z.infer<typeof IncompleteExportSchema>;

/** Keys name something the origin has configured. No spaces and no "@", so they cannot carry a message or an address. */
const configuredKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);

export const IncompleteReminderSchema = z
  .strictObject({ ...ReminderRequestDtoSchema.shape, program_id: programId, template_key: configuredKey, campaign_key: configuredKey })
  // `.shape` drops the refinement of the DTO, so it is repeated here.
  .refine((body) => !body.is_final_deadline || body.holdout_percent === 0, { path: ['holdout_percent'] });
export type IncompleteReminder = z.infer<typeof IncompleteReminderSchema>;

/** Before any session or database work. A request without either header does not come from a browser. */
export function assertSameOrigin(request: Request, appUrl: string): void {
  const site = request.headers.get('sec-fetch-site');
  const origin = request.headers.get('origin');
  // Both are checked: a browser that sends one correctly may still be wrong about the other.
  if ((site !== null && site !== 'same-origin' && site !== 'none') || (origin !== null && origin !== new URL(appUrl).origin)) {
    throw new ApiError(403, 'cross_site_request', 'This request did not come from the app.');
  }
}

/** Fields that would look up one person, or everyone behind one source. The origin refuses them as well. */
const FORBIDDEN_FILTER = /^(?:subject_ids?|external_subject_ids?|source_buckets?|placement_refs?|campaigns?|utm_.*)$/;

export async function readWrapper<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  const body = await readBody(request, z.json());
  if (typeof body === 'object' && body !== null && Object.keys(body).some((key) => FORBIDDEN_FILTER.test(key))) {
    throw new ApiError(400, 'forbidden_filter', 'This filter is not available for contact data.');
  }
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  if (parsed.error.issues.some((issue) => issue.path[0] === 'reason')) {
    throw new ApiError(400, 'invalid_reason', `Give a reason of at least ${EXPORT_REASON_MIN} characters, without contact data.`);
  }
  throw new ApiError(400, 'invalid_request', 'The request is not valid.');
}
