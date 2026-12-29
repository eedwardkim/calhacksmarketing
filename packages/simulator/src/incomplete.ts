import { createHash } from 'node:crypto';
import {
  COOLDOWN_MIN_H, type IncompleteRequestDto, type IncompleteResponseDto, REMINDER_MAX_PER_PROGRAM, type ReminderRequestDto,
  type ReminderResponseDto, type SubjectHmacKeyring,
} from '@waggle/contracts';
import { createEventBuilders, deriveExternalSubjectId, type OriginProgramConfig } from '@waggle/conversion-sdk';
import { v7 as uuidv7 } from 'uuid';
import type { MemoryOutbox } from './outbox';
import { idleHours, type People, type Person } from './people';
import type { SimulatedStage } from './tenant';

// The origin's own part of V3 §4.3. Authentication, the review window and the filter rules are the SDK's.

export interface IncompleteSourceDeps {
  config: OriginProgramConfig;
  subjectKeys: SubjectHmacKeyring;
  stages: readonly SimulatedStage[];
  people: People;
  outbox: MemoryOutbox;
  now: () => Date;
}

export interface IncompleteSource {
  listIncomplete(query: IncompleteRequestDto): Promise<IncompleteResponseDto>;
  sendReminders(request: ReminderRequestDto): Promise<ReminderResponseDto>;
}

export function createIncompleteSource(deps: IncompleteSourceDeps): IncompleteSource {
  const { config, people, outbox } = deps;
  const formStage = deps.stages.find(({ sections }) => sections.length > 0);
  const events = createEventBuilders(deps);
  const runs = new Map<string, Promise<ReminderResponseDto>>();

  function started({ stage_key, min_idle_hours = 0 }: Pick<IncompleteRequestDto, 'stage_key' | 'min_idle_hours'>, now: Date): Person[] {
    if (!formStage || (stage_key !== undefined && stage_key !== formStage.key)) return [];
    return people.all().filter((person) => person.hasStarted && idleHours(person, now) >= min_idle_hours);
  }

  function toItem(person: Person, stage: SimulatedStage, now: Date): IncompleteResponseDto['items'][number] {
    const { sections } = stage;
    const furthest = sections.findLast(({ key }) => person.completedSectionKeys.includes(key));
    return {
      identity_namespace: config.identityNamespace,
      external_subject_id: subjectIdOf(person),
      email: `${person.originUserId}@example.invalid`,
      first_name: `Person ${person.sequence}`,
      stage_key: stage.key,
      completed_section_keys: person.completedSectionKeys,
      total_sections: sections.length,
      furthest_section_label: furthest?.label ?? stage.label,
      last_active_at_hour: person.lastActiveAt.toISOString(), // the SDK cuts it down to the hour
      idle_hours: idleHours(person, now),
    };
  }

  function subjectIdOf({ originUserId }: Person): string {
    return deriveExternalSubjectId(deps.subjectKeys, config.identityNamespace, originUserId).externalSubjectId;
  }

  async function runReminders(request: ReminderRequestDto): Promise<ReminderResponseDto> {
    const now = deps.now();
    const candidates = started(request, now).map((person) => ({ person, skipped: skipReason(person, now) }));
    const countOf = (reason: SkipReason) => candidates.filter(({ skipped }) => skipped === reason).length;
    const eligible = candidates.filter(({ skipped }) => skipped === null).map(({ person }) => person);
    const recipients = eligible.slice(0, request.max_recipients).map((person) => ({
      person,
      arm: isHeldOut(subjectIdOf(person), request) ? ('holdout' as const) : ('sent' as const),
    }));
    const sent = recipients.filter(({ arm }) => arm === 'sent');
    const run_id = uuidv7();

    if (!request.dry_run) {
      await outbox.transaction(async (tx) => {
        for (const { person, arm } of recipients) {
          const payload = { campaign_key: request.campaign_key, run_id, arm, template_key: request.template_key };
          tx.append(events.reminderAssigned({ originUserId: person.originUserId, occurredAt: now, payload }));
        }
        tx.onCommit(() => {
          for (const { person } of sent) person.remindersSentAt.push(now);
        });
      });
    }
    return {
      run_id,
      idempotency_key: request.idempotency_key,
      dry_run: request.dry_run,
      status: request.dry_run ? 'preview' : 'completed', // nothing is ever mailed, so there is no queue to wait for
      counts: {
        eligible: eligible.length,
        skipped_cooldown: countOf('cooldown'),
        skipped_cap: countOf('cap'),
        skipped_opted_out: countOf('opted_out'),
        skipped_terminal: countOf('terminal'),
        holdout_assigned: recipients.length - sent.length,
        queued_for_send: sent.length,
      },
      reason_code: null,
    };
  }

  return {
    async listIncomplete(query) {
      const now = deps.now();
      const after = query.cursor === undefined ? 0 : decodeCursor(query.cursor);
      const incomplete = started(query, now).filter(({ hasReachedGoal }) => !hasReachedGoal);
      const rest = incomplete.filter(({ sequence }) => sequence > after);
      const page = rest.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: formStage ? page.map((person) => toItem(person, formStage, now)) : [],
        next_cursor: last && rest.length > page.length ? encodeCursor(last.sequence) : null,
        snapshot_at: now.toISOString(),
        total_incomplete_estimate: incomplete.length,
      };
    },

    async sendReminders(request) {
      if (request.dry_run) return runReminders(request);
      // Remembers the promise and not its result, so that a retry during the run joins it.
      const run = runs.get(request.idempotency_key) ?? runReminders(request);
      runs.set(request.idempotency_key, run);
      return run;
    },
  };
}

type SkipReason = 'terminal' | 'opted_out' | 'cap' | 'cooldown';

function skipReason({ hasReachedGoal, optedOut, remindersSentAt }: Person, now: Date): SkipReason | null {
  if (hasReachedGoal) return 'terminal';
  if (optedOut) return 'opted_out';
  if (remindersSentAt.length >= REMINDER_MAX_PER_PROGRAM) return 'cap';
  const lastSentAt = remindersSentAt.at(-1);
  return lastSentAt && now.getTime() - lastSentAt.getTime() < COOLDOWN_MIN_H * 3_600_000 ? 'cooldown' : null;
}

/** Depends on person and campaign only, so nobody changes arms between two runs of one campaign. */
function isHeldOut(externalSubjectId: string, { campaign_key, holdout_percent }: ReminderRequestDto): boolean {
  const digest = createHash('sha256').update(`${campaign_key}\0${externalSubjectId}`).digest();
  return digest.readUInt32BE(0) % 100 < holdout_percent;
}

function encodeCursor(sequence: number): string {
  return Buffer.from(String(sequence)).toString('base64url');
}

function decodeCursor(cursor: string): number {
  const sequence = Buffer.from(cursor, 'base64url').toString();
  if (!/^\d+$/.test(sequence)) throw new RangeError('unknown cursor');
  return Number(sequence);
}
