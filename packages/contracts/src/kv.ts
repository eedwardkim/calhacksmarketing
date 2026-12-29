import { z } from 'zod';
import { HostStatusSchema, LinkStatusSchema, ProgramStateSchema } from './enums';
import { CountSchema, HttpsUrlSchema, Iso8601Schema, Ref7Schema, UuidSchema } from './primitives';
import { isValidRef7, normalizeBareRef7 } from './ref-codec';

// V3 §3.5 edge KV contracts. Key material never goes into KV.

export const EdgeHostKvValueSchema = z.strictObject({
  v: CountSchema,
  host_id: UuidSchema,
  org_id: UuidSchema.nullable(),
  status: HostStatusSchema,
});
export type EdgeHostKvValue = z.infer<typeof EdgeHostKvValueSchema>;

export const EdgeBindingKvValueSchema = z.strictObject({
  v: CountSchema,
  org_id: UuidSchema,
  program_id: UuidSchema,
  placement_ref_id: UuidSchema,
  ref_code: Ref7Schema,
  is_nurture: z.boolean(),
  status: LinkStatusSchema,
  retired_at: Iso8601Schema.nullable(),
  fallback_url: HttpsUrlSchema.nullable(),
  schedule: z.record(ProgramStateSchema, z.strictObject({ destination_url: HttpsUrlSchema })),
});
export type EdgeBindingKvValue = z.infer<typeof EdgeBindingKvValueSchema>;

export const ProgramStateKvValueSchema = z.strictObject({
  v: CountSchema,
  state: ProgramStateSchema,
  fallback_url: HttpsUrlSchema.nullable(),
  updated_at: Iso8601Schema,
});
export type ProgramStateKvValue = z.infer<typeof ProgramStateKvValueSchema>;

/** Lowercase punycode without a trailing dot. Throws on anything that is not a bare hostname. */
export function normalizeHostname(hostname: string): string {
  const bare = hostname.replace(/\.$/, '');
  if (!/^[^\s/\\?#@:%[\]]+$/.test(bare) || !URL.canParse(`https://${bare}`)) throw new RangeError('invalid hostname');
  const normalized = new URL(`https://${bare}`).hostname;
  // The URL parser keeps empty labels ("a..b", "a..") and turns other Unicode full stops into dots.
  if (normalized.split('.').includes('')) throw new RangeError('invalid hostname');
  return normalized;
}

/** Canonical ref7 codes become uppercase, aliases lowercase. */
export function normalizeBindingCode(input: string): string {
  const ref7 = normalizeBareRef7(input);
  return ref7 !== null && isValidRef7(ref7) ? ref7 : input.toLowerCase();
}

export function kvHostKey(hostname: string): string {
  return `h:${normalizeHostname(hostname)}`;
}

export function kvBindingKey(hostId: string, codeNorm: string): string {
  // A publisher and a redirector that disagree on casing would miss silently, so refuse unnormalised codes.
  if (!isValidRef7(codeNorm) && !/^[^\sA-Z/]+(?:\/[^\sA-Z/]+)?$/.test(codeNorm)) {
    throw new RangeError('binding code is not normalized');
  }
  return `b:${hostId.toLowerCase()}:${codeNorm}`;
}

export function kvProgramStateKey(programId: string): string {
  return `ps:${programId.toLowerCase()}`;
}

/** Writes skip when existing.v >= incoming.v, so late publishes cannot roll state back. */
export function shouldWriteKv(existing: { v: number } | null | undefined, incoming: { v: number }): boolean {
  return existing === null || existing === undefined || existing.v < incoming.v;
}
