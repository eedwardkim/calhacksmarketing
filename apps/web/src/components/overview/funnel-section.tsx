import { SMALL_SAMPLE_SUPPRESS_N } from '@waggle/contracts/constants';
import type { FunnelStep } from '@waggle/contracts/dtos';
import { Empty, Funnel, Section } from '@waggle/ui';
import { ProvenanceNote } from '../shared/provenance';

/** These counts do not come from an attribution run. One that is missing belongs to a small group. */
export function FunnelSection({ steps }: { steps: readonly FunnelStep[] }) {
  return (
    <Section title="Pace & Funnel">
      {steps.length === 0 ? (
        <Empty>This program has no funnel stages yet. Add them in Settings.</Empty>
      ) : (
        <Funnel
          label="Active conversions by stage" missing="Not shown, because the group is too small"
          steps={steps.map(({ stage_key, label, count, rate_from_previous }) => ({ key: stage_key, label, count, rate: rate_from_previous }))}
        />
      )}
      {steps.some((step) => step.count === null) ? (
        <p className="wg-secondary insights-note">
          A dash means that fewer than {SMALL_SAMPLE_SUPPRESS_N} people have reached a stage, or that the count would reveal a smaller group.
        </p>
      ) : null}
      <ProvenanceNote of={steps.map(({ provenance }) => provenance)} />
    </Section>
  );
}
