import { hasControlChar, UuidSchema } from '@waggle/contracts/primitives';
import { z } from 'zod';

/** PostgreSQL returns lowercase UUIDs, so ids from requests are compared in that form. */
export const IdSchema = UuidSchema.transform((id) => id.toLowerCase());

/** One line of text that people read. */
export const LabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((value) => !hasControlChar(value));

/** The same test as the audit log, which can never be erased and therefore refuses contact data. */
const EMAIL_LIKE = /[^\s@"'<>(),;:]+@[^\s@"'<>(),;:]+/;
export const hasContactData = (text: string): boolean => EMAIL_LIKE.test(text);

/** Matches source_bucket_key_format, and keeps the other keys in the same shape. */
export const KeySchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);

export const PositionSchema = z.int().min(0).max(10_000);

/** The integer columns are int4. */
export const MAX_INT4 = 2_147_483_647;

export const ProgramQuerySchema = z.object({ program_id: IdSchema });
