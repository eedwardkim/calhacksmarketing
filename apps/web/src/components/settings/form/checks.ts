/** Error copy by field name. Entries of a list are named like `sections.0.label`. */
export type FieldErrors = Record<string, string>;

export type FormResult<Body> = { ok: true; body: Body } | { ok: false; errors: FieldErrors; message: string };

const MARKED = 'Nothing was saved. Check the marked fields.';

/** Collects what is wrong with a form, so a person sees every problem at once. */
export function createChecks() {
  const errors: FieldErrors = {};
  return {
    /** Undefined is an invalid value. It never gets out, because `result` drops the body then. */
    need<T>(field: string, value: T | undefined, message: string): T {
      if (value === undefined) errors[field] = message;
      return value as T;
    },
    result: <Body>(body: Body): FormResult<Body> => (Object.keys(errors).length === 0 ? { ok: true, body } : { ok: false, errors, message: MARKED }),
  };
}

/** Only what differs: some fields ask for a fresh sign-in as soon as a request names them. */
export function changesOf<T extends object>(before: T, result: FormResult<Partial<T>>): FormResult<Partial<T>> {
  if (!result.ok) return result;
  const changed = Object.entries(result.body).filter(([name, value]) => JSON.stringify(value) !== JSON.stringify(before[name as keyof T]));
  if (changed.length === 0) return { ok: false, errors: {}, message: 'Nothing has changed yet.' };
  return { ok: true, body: Object.fromEntries(changed) as Partial<T> };
}
