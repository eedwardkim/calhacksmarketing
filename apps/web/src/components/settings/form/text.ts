import { KeySchema, LabelSchema } from '../../../app/api/programs/_shared/fields';

// The rules of the API, so a form and its route cannot disagree. Undefined means not valid.

export const readLabel = (text: string): string | undefined => LabelSchema.safeParse(text).data;
export const readOptionalLabel = (text: string): string | null | undefined => (text.trim() === '' ? null : readLabel(text));
export const readKey = (text: string): string | undefined => KeySchema.safeParse(text.trim()).data;
/** Null is an empty field. */
export const readCount = (text: string): number | null | undefined => {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  return /^\d{1,9}$/.test(trimmed) ? Number(trimmed) : undefined;
};

export const LABEL_ERROR = 'Enter 1 to 200 characters.';
export const KEY_ERROR = 'Use lowercase letters, digits, dashes and underscores, up to 64 characters.';
export const MONEY_ERROR = 'Enter digits with at most two decimals, such as 1250.50.';
