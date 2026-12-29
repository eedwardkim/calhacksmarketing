import type { EventEnvelope, StateAction, SubjectDeletedReason } from '@waggle/contracts';
import { createEventBuilders, type EventBuilderDeps } from '@waggle/conversion-sdk';

// Application lifecycle of the origin -> canonical events (V3 §4.1).

/**
 * One committed change to an applicant's account or application.
 *
 * This shape is an assumption of this package. The origin's repository has not been read yet, so nothing
 * here is taken from its models, and only stubs have verified it. Whoever wires the origin maps its real
 * hooks to these kinds.
 *
 * There is deliberately no field for answers, scores, decisions or files.
 */
export type HiveLifecycleChange =
  | { kind: 'account_created'; isReturning?: boolean; referrerOriginUserId?: string | null }
  | {
      kind: 'section_saved';
      /** Every section that is complete now, not only the one that was just saved. */
      completedSectionKeys: readonly string[];
      currentSectionKey: string | null;
    }
  | {
      kind:
        | 'draft_started'
        | 'submitted'
        | 'withdrawn'
        | 'resubmitted'
        | 'checked_in'
        | 'account_deleted'
        | 'tracking_opted_out';
    };

export interface HiveLifecycleInput {
  /** The origin's opaque user id, never an email address. */
  originUserId: string;
  occurredAt: Date;
  change: HiveLifecycleChange;
}

export interface HiveLifecycleDeps extends EventBuilderDeps {
  /** The section keys configured for the program. Core refuses any other. */
  sectionKeys: readonly string[];
}

/**
 * The events to append to the outbox, in the transaction that makes the change. Report `draft_started`
 * before the first `section_saved`: core has no conversion to update until then.
 */
export function createHiveLifecycleMapper(deps: HiveLifecycleDeps): (input: HiveLifecycleInput) => EventEnvelope[] {
  const events = createEventBuilders(deps);
  const sectionKeys = new Set(deps.sectionKeys);

  /** Without this check, form content that ends up in the wrong field would leave the origin as a "key". */
  function knownSection(key: string): string {
    if (!sectionKeys.has(key)) throw new RangeError('unknown section key');
    return key;
  }

  return ({ originUserId, occurredAt, change }) => {
    const who = { originUserId, occurredAt };
    const stage = (stage_key: string, state_action: StateAction = 'entered') => [
      events.stageEntered({ ...who, payload: { stage_key, state_action } }),
    ];
    const deletion = (reason: SubjectDeletedReason) =>
      events.subjectDeleted({ ...who, payload: { reason, requested_at: occurredAt.toISOString() } });

    // Every payload names its fields one by one, so nothing else on `change` can reach an event.
    switch (change.kind) {
      case 'account_created':
        return [
          events.stageEntered({
            ...who,
            referrerOriginUserId: change.referrerOriginUserId,
            payload: { stage_key: 'account_created', state_action: 'entered', is_returning: change.isReturning ?? null },
          }),
        ];
      case 'draft_started':
        return stage('started');
      case 'section_saved':
        return [
          events.stageProgress({
            ...who,
            payload: {
              stage_key: 'started',
              completed_section_keys: change.completedSectionKeys.map(knownSection),
              current_section_key: change.currentSectionKey === null ? null : knownSection(change.currentSectionKey),
              last_active_at: occurredAt.toISOString(),
            },
          }),
        ];
      case 'submitted':
        return stage('submitted');
      case 'withdrawn':
        return stage('submitted', 'withdrawn'); // a state of the submission, not a stage of its own (V3 Appendix A)
      case 'resubmitted':
        return stage('submitted', 'resubmitted');
      case 'checked_in':
        return stage('checked_in');
      case 'account_deleted':
        return deletion('erased');
      case 'tracking_opted_out':
        return deletion('opt_out');
    }
  };
}
