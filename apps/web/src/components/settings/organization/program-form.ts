import type { ProgramSettings } from '@waggle/contracts/dtos';
import { type AudienceAgePolicy, AudienceAgePolicySchema, type ProgramState } from '@waggle/contracts/enums';
import { CurrencySchema, IanaTimezoneSchema } from '@waggle/contracts/primitives';
import { changesOf, createChecks, type FormResult } from '../form/checks';
import { centsToInput, parseCents } from '../form/money';
import { LABEL_ERROR, MONEY_ERROR, readLabel, readOptionalLabel } from '../form/text';
import { fromUtcInput, toUtcInput } from '../form/utc';

export interface ProgramFields {
  name: string;
  slug: string;
  series_key: string;
  timezone: string;
  currency: string;
  default_labor_rate: string;
  current_state: ProgramState;
  program_end_at: string;
  allow_bare_fallback: boolean;
  decision_blindness_enabled: boolean;
}

/** Only a new program states its audience here. Later it is a privacy setting. */
export interface NewProgramFields extends ProgramFields {
  audience_age_policy: AudienceAgePolicy | '';
}

export const EMPTY_PROGRAM: NewProgramFields = {
  name: '', slug: '', series_key: '', timezone: '', currency: '', default_labor_rate: '', current_state: 'pre_open', program_end_at: '',
  allow_bare_fallback: true, decision_blindness_enabled: false, audience_age_policy: '',
};

export const programFields = (program: ProgramSettings): ProgramFields => ({
  name: program.name,
  slug: program.slug,
  series_key: program.series_key ?? '',
  timezone: program.timezone,
  currency: program.currency,
  default_labor_rate: centsToInput(program.default_labor_rate_cents),
  current_state: program.current_state,
  program_end_at: toUtcInput(program.program_end_at),
  allow_bare_fallback: program.allow_bare_fallback,
  decision_blindness_enabled: program.decision_blindness_enabled,
});

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

function readProgram(values: ProgramFields, storedEnd: string | null) {
  const { need, result } = createChecks();
  const slug = values.slug.trim();
  const body = {
    name: need('name', readLabel(values.name), LABEL_ERROR),
    slug: need('slug', SLUG.test(slug) ? slug : undefined, 'Use lowercase letters, digits and dashes, up to 64 characters.'),
    series_key: need('series_key', readOptionalLabel(values.series_key), LABEL_ERROR),
    timezone: need('timezone', IanaTimezoneSchema.safeParse(values.timezone.trim()).data, 'Enter a time zone name such as Europe/Berlin or UTC.'),
    currency: need('currency', CurrencySchema.safeParse(values.currency.trim().toUpperCase()).data, 'Enter a currency code with three letters, such as USD.'),
    default_labor_rate_cents: need('default_labor_rate', parseCents(values.default_labor_rate), MONEY_ERROR),
    current_state: values.current_state,
    program_end_at: need('program_end_at', fromUtcInput(values.program_end_at, storedEnd), 'Enter a complete date and time.'),
    allow_bare_fallback: values.allow_bare_fallback,
    decision_blindness_enabled: values.decision_blindness_enabled,
  };
  return { need, result, body };
}

export function programCreateBody(values: NewProgramFields) {
  const { need, result, body } = readProgram(values, null);
  const audience = need(
    'audience_age_policy', AudienceAgePolicySchema.safeParse(values.audience_age_policy).data, 'Say who the audience is. This decides which data may be kept.',
  );
  return result({ ...body, audience_age_policy: audience });
}

export function programPatchBody(program: ProgramSettings, values: ProgramFields): FormResult<Partial<ProgramSettings>> {
  const { result, body } = readProgram(values, program.program_end_at);
  return changesOf(program, result(body));
}
