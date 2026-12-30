import type { EventEnvelope, StageEnteredPayload, StateAction, SubjectHmacKeyring } from '@waggle/contracts';
import { createEventBuilders } from '@waggle/conversion-sdk';
import { originConfig, type SimulatedStage, type SimulatedTenant } from './tenant';

// Ready-made event sequences that core must accept one after the other. Stage names come from the fixture, and
// which stage plays which part follows from its flags.

const STEP_MS = 3_600_000;

export interface JourneyInput {
  tenant: SimulatedTenant;
  subjectKeys: SubjectHmacKeyring;
  originUserId: string;
  /** The time of the first event. Every further one follows an hour later. */
  startAt: Date;
}

/**
 * Enters every stage up to the goal, completes the sections one at a time, reaches the goal, withdraws and
 * submits again.
 */
export function progressJourney(input: JourneyInput): EventEnvelope[] {
  const { stages, manifest } = input.tenant;
  const goal = goalOf(input.tenant);
  if (!manifest.supports_stage_progress || goal.isRepeatable || !goal.isReversible) {
    throw new RangeError('the tenant has no progress towards a single, reversible goal');
  }
  const script = createScript(input);
  for (const stage of stages.slice(0, stages.indexOf(goal) + 1)) {
    script.enter(stage);
    stage.sections.forEach((_, index) => script.progress(stage, index + 1));
  }
  script.enter(goal, 'withdrawn');
  script.enter(goal, 'resubmitted');
  return script.events;
}

/**
 * Reaches the goal twice, once per `instance_key`, and takes the second one back. A refund reverses that
 * conversion and, where the tenant has a stage for it, is recorded there under the same key.
 */
export function repeatableJourney(input: JourneyInput): EventEnvelope[] {
  const { stages, manifest } = input.tenant;
  const goal = goalOf(input.tenant);
  if (!manifest.supports_repeat_conversions || !goal.isRepeatable || !goal.isReversible) {
    throw new RangeError('the tenant has no goal that can be reached and reversed repeatedly');
  }
  // Behind the goal, outside the funnel and final: such a stage can only record what became of a conversion.
  const refund = stages.slice(stages.indexOf(goal) + 1).find((stage) => stage.isRepeatable && !stage.isFunnelEligible && !stage.isReversible);

  const script = createScript(input);
  script.enter(goal, 'entered', 'order-1');
  script.enter(goal, 'entered', 'order-2');
  script.enter(goal, 'reversed', 'order-2');
  if (refund) script.enter(refund, 'entered', 'order-2');
  return script.events;
}

function goalOf({ stages }: SimulatedTenant): SimulatedStage {
  const goal = stages.find(({ isPrimaryGoal }) => isPrimaryGoal);
  if (!goal) throw new RangeError('the tenant has no primary goal');
  return goal;
}

function createScript({ tenant, subjectKeys, originUserId, startAt }: JourneyInput) {
  const builders = createEventBuilders({ config: originConfig(tenant), subjectKeys });
  const events: EventEnvelope[] = [];
  const next = () => ({ originUserId, occurredAt: new Date(startAt.getTime() + events.length * STEP_MS) });

  return {
    events,
    enter(stage: SimulatedStage, state_action: StateAction = 'entered', instance_key?: string) {
      const instance: Pick<StageEnteredPayload, 'instance_key'> = instance_key === undefined ? {} : { instance_key };
      events.push(builders.stageEntered({ ...next(), payload: { stage_key: stage.key, state_action, ...instance } }));
    },
    progress({ key, sections }: SimulatedStage, completed: number) {
      const keys = sections.map((section) => section.key);
      const { occurredAt, ...who } = next();
      const payload = {
        stage_key: key,
        completed_section_keys: keys.slice(0, completed),
        current_section_key: keys[completed] ?? null,
        last_active_at: occurredAt.toISOString(),
      };
      events.push(builders.stageProgress({ ...who, occurredAt, payload }));
    },
  };
}
