import { EntrySemanticsSchema, type StageKind, StageKindSchema } from '@waggle/contracts/enums';
import { z } from 'zod';
import { changesOf, createChecks, type FormResult } from '../form/checks';
import { KEY_ERROR, LABEL_ERROR, readCount, readKey, readLabel } from '../form/text';

export const STAGE_KIND_LABELS: Readonly<Record<StageKind, string>> = {
  subject_conversion: 'Conversion of a person',
  attendance: 'Attendance',
  custom: 'Custom',
};

/** In the order in which the form and the list name them. */
export const STAGE_FLAGS = [
  { name: 'is_primary_goal', label: 'Primary goal', short: 'Primary goal' },
  { name: 'is_terminal', label: 'Final stage of the program', short: 'Final' },
  { name: 'is_funnel_eligible', label: 'Shown in funnels', short: 'In funnels' },
  { name: 'is_reversible', label: 'Can be withdrawn or reversed', short: 'Reversible' },
  { name: 'is_repeatable', label: 'Can happen more than once per person', short: 'Repeatable' },
  { name: 'is_decision_blind', label: 'Hidden from marketing until decisions are out', short: 'Decision-blind' },
  { name: 'supports_section_progress', label: 'Reports progress by section', short: 'Section progress' },
] as const;
type FlagName = (typeof STAGE_FLAGS)[number]['name'];

const SectionSchema = z.object({ section_key: z.string(), label: z.string(), position: z.int() });
export const StageSchema = z.object({
  id: z.string(),
  key: z.string(),
  label: z.string(),
  position: z.int(),
  stage_kind: StageKindSchema,
  is_primary_goal: z.boolean(),
  is_terminal: z.boolean(),
  is_funnel_eligible: z.boolean(),
  is_reversible: z.boolean(),
  is_repeatable: z.boolean(),
  is_decision_blind: z.boolean(),
  supports_section_progress: z.boolean(),
  entry_semantics: EntrySemanticsSchema,
  sections: z.array(SectionSchema),
});
export type Stage = z.infer<typeof StageSchema>;

export interface SectionFields {
  section_key: string;
  label: string;
  position: string;
}

export interface StageFields extends Record<FlagName, boolean> {
  key: string;
  label: string;
  position: string;
  stage_kind: StageKind;
  sections: SectionFields[];
}

export const newStage = (position: number): StageFields => ({
  key: '', label: '', position: String(position), stage_kind: 'subject_conversion', is_primary_goal: false, is_terminal: false, is_funnel_eligible: true,
  is_reversible: false, is_repeatable: false, is_decision_blind: false, supports_section_progress: false, sections: [],
});

export const stageFields = ({ id: _id, entry_semantics: _semantics, position, sections, ...stage }: Stage): StageFields => ({
  ...stage,
  position: String(position),
  sections: sections.map((section) => ({ ...section, position: String(section.position) })),
});

/** One after the last, for a new stage or section. */
export const nextPosition = (items: readonly { position: string | number }[]): number =>
  Math.max(0, ...items.map(({ position }) => Number(position)).filter(Number.isFinite)) + 1;

const POSITION_MAX = 10_000;
const POSITION_ERROR = 'Enter a whole number from 0 to 10000.';

function readPosition(text: string): number | undefined {
  const position = readCount(text);
  return position === null || position === undefined || position > POSITION_MAX ? undefined : position;
}

function readStage(values: StageFields) {
  const { need, result } = createChecks();
  const { sections: sectionFields, key, label, position, ...choices } = values;
  // Without section progress the API removes the sections, and would refuse any that are sent.
  const sections = (choices.supports_section_progress ? sectionFields : []).map((section, i) => ({
    section_key: need(`sections.${i}.section_key`, readKey(section.section_key), KEY_ERROR),
    label: need(`sections.${i}.label`, readLabel(section.label), LABEL_ERROR),
    position: need(`sections.${i}.position`, readPosition(section.position), POSITION_ERROR),
  }));
  sections.forEach(({ section_key }, i) => {
    const repeated = section_key !== undefined && sections.findIndex((other) => other.section_key === section_key) < i;
    if (repeated) need(`sections.${i}.section_key`, undefined, 'Another section already has this key.');
  });
  return result({
    ...choices,
    key: need('key', readKey(key), KEY_ERROR),
    label: need('label', readLabel(label), LABEL_ERROR),
    position: need('position', readPosition(position), POSITION_ERROR),
    sections,
  });
}

export function stageCreateBody(programId: string, values: StageFields) {
  const read = readStage(values);
  return read.ok ? { ...read, body: { program_id: programId, ...read.body } } : read;
}

export const stagePatchBody = (stage: Stage, values: StageFields): FormResult<Partial<Stage>> => changesOf<Stage>(stage, readStage(values));
