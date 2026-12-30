import { formatCount, formatRatio } from './format';
import { Status, type StatusTone, Unavailable } from './status';

export type SectionState = 'done' | 'skipped' | 'incomplete';

export interface SectionDefinition {
  key: string;
  label: string;
}

/** `sections` in order. A gap before the furthest completed section was skipped, not merely left for later. */
export function sectionStates(sections: readonly SectionDefinition[], completed: readonly string[]): SectionState[] {
  const done = new Set(completed);
  const furthest = sections.findLastIndex((section) => done.has(section.key));
  return sections.map((section, index) => (done.has(section.key) ? 'done' : index < furthest ? 'skipped' : 'incomplete'));
}

export function sectionSummary(states: readonly SectionState[]): string {
  const count = (state: SectionState) => states.filter((candidate) => candidate === state).length;
  const skipped = count('skipped');
  return `${count('done')}/${states.length} done${skipped > 0 ? ` · ${skipped} skipped` : ''}`;
}

export function SectionProgress({ sections, completed }: { sections: readonly SectionDefinition[]; completed: readonly string[] }) {
  if (sections.length === 0) return <Unavailable reason="This stage has no sections" />;
  const states = sectionStates(sections, completed);
  return (
    <span className="wg-progress">
      <span className="wg-squares" aria-hidden="true">
        {states.map((state, index) => <span key={sections[index]?.key} className="wg-square" data-state={state} title={sections[index]?.label} />)}
      </span>
      <span className="wg-secondary wg-num">{sectionSummary(states)}</span>
    </span>
  );
}

export interface FunnelStepView {
  key: string;
  label: string;
  count: number | null;
  /** Share of the previous step, as a fraction. */
  rate: number | null;
}

/** Index of the largest loss between two neighbouring steps, or -1 when nothing is lost or known. */
export function steepestDrop(steps: readonly FunnelStepView[]): number {
  let index = -1;
  let lowest = 1;
  steps.forEach((step, at) => {
    if (step.rate !== null && step.rate < lowest) {
      lowest = step.rate;
      index = at;
    }
  });
  return index;
}

/** `missing` says why a step has no count. */
export function Funnel({ steps, label, missing = 'No attribution run yet' }: { steps: readonly FunnelStepView[]; label: string; missing?: string }) {
  const largest = Math.max(1, ...steps.map((step) => step.count ?? 0));
  const steepest = steepestDrop(steps);
  return (
    <ol className="wg-funnel" aria-label={label}>
      {steps.map((step, index) => (
        <li key={step.key} data-steepest={index === steepest || undefined}>
          <span>{step.label}</span>
          <span className="wg-bar" aria-hidden="true"><span style={{ width: `${((step.count ?? 0) / largest) * 100}%` }} /></span>
          <span className="wg-funnel-value">
            {step.count === null ? <Unavailable reason={missing} /> : formatCount(step.count)}
            {step.rate === null ? null : <span className="wg-secondary"> · {formatRatio(step.rate)}</span>}
          </span>
          {index === steepest ? <Status tone="steepest-drop">Steepest drop</Status> : null}
        </li>
      ))}
    </ol>
  );
}

export interface StripLevelView {
  level: number;
  label: string;
  /** Null while no source can report this level. */
  count: number | null;
  /** Percent of all accounts, 0 to 100. */
  pct: number | null;
}

/** Every account is counted once, at the first level that applies, so the levels add up to the total. */
export function ReconciliationStrip({ total, levels, note }: { total: number | null; levels: readonly StripLevelView[]; note?: { tone: StatusTone; text: string } }) {
  return (
    <section className="wg-strip" aria-label="Account reconciliation">
      <div className="wg-actions">
        <strong style={{ fontWeight: 500 }}>Total accounts: {total === null ? <Unavailable /> : <span className="wg-num">{formatCount(total)}</span>}</strong>
        {note ? <Status tone={note.tone}>{note.text}</Status> : null}
      </div>
      <ol>
        {levels.map(({ level, label, count, pct }) => (
          <li key={level} data-level={level}>
            <span className="wg-strip-label">{level}. {label}</span>
            <span className="wg-strip-value">
              {count === null ? <Unavailable /> : formatCount(count)}
              {pct === null ? null : <span className="wg-secondary"> · {pct.toFixed(1)}%</span>}
            </span>
            <span className="wg-bar" aria-hidden="true"><span style={{ width: `${pct ?? 0}%` }} /></span>
          </li>
        ))}
      </ol>
    </section>
  );
}
