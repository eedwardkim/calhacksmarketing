'use client';

import { Button, TextField } from '@waggle/ui';
import type { FieldErrors } from '../form/checks';
import { nextPosition, type SectionFields } from './stage-form';

const SECTIONS_MAX = 50;

interface SectionListProps {
  sections: readonly SectionFields[];
  errors: FieldErrors;
  onChange: (sections: SectionFields[]) => void;
}

/** The whole list belongs to the stage and is saved with it. */
export function SectionList({ sections, errors, onChange }: SectionListProps) {
  const change = (index: number, patch: Partial<SectionFields>) => onChange(sections.map((section, i) => (i === index ? { ...section, ...patch } : section)));
  return (
    <div className="wg-wide settings-stack">
      <h3>Sections</h3>
      <p className="wg-hint">Steps of a draft, in order of position. Creating the account is a stage of its own, never a section.</p>
      {sections.map((section, i) => (
        <fieldset key={i} className="settings-group settings-entry">
          <legend className="wg-legend">Section {i + 1}</legend>
          <TextField
            label="Label" value={section.label} error={errors[`sections.${i}.label`]} onChange={(event) => change(i, { label: event.target.value })}
          />
          <TextField
            label="Key" mono value={section.section_key} error={errors[`sections.${i}.section_key`]}
            onChange={(event) => change(i, { section_key: event.target.value })}
          />
          <TextField
            label="Position" inputMode="numeric" value={section.position} error={errors[`sections.${i}.position`]}
            onChange={(event) => change(i, { position: event.target.value })}
          />
          <div className="wg-wide wg-actions">
            <Button onClick={() => onChange(sections.filter((_, other) => other !== i))}>Remove section {i + 1}</Button>
          </div>
        </fieldset>
      ))}
      <div className="wg-actions">
        <Button
          disabled={sections.length >= SECTIONS_MAX}
          onClick={() => onChange([...sections, { section_key: '', label: '', position: String(nextPosition(sections)) }])}
        >
          Add section
        </Button>
      </div>
    </div>
  );
}
