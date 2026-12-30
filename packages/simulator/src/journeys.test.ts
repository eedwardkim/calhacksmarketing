import { type EventEnvelope, EventEnvelopeSchema } from '@waggle/contracts';
import { createHiveLifecycleMapper, type HiveLifecycleChange } from '@waggle/connectors-hive/lifecycle';
import { describe, expect, it } from 'vitest';
import { progressJourney, repeatableJourney } from './journeys';
import { generateSimulatorKeys } from './keys';
import { loadTenant, originConfig, SIMULATED_TENANTS } from './tenant';

const { subject: subjectKeys } = generateSimulatorKeys();
const startAt = new Date('2026-10-01T12:00:00.000Z');
const progressTenant = loadTenant(SIMULATED_TENANTS.progressOrigin);
const repeatTenant = loadTenant(SIMULATED_TENANTS.repeatConversions);
const input = (tenant = progressTenant) => ({ tenant, subjectKeys, originUserId: 'user-42', startAt });

const goalOf = (tenant: typeof progressTenant) => tenant.stages.find(({ isPrimaryGoal }) => isPrimaryGoal)?.key;

function expectValid(events: EventEnvelope[]): void {
  for (const event of events) expect(EventEnvelopeSchema.parse(event)).toEqual(event);
  expect(new Set(events.map(({ event_id }) => event_id)).size).toBe(events.length);
  const times = events.map(({ occurred_at }) => occurred_at);
  expect(times[0]).toBe('2026-10-01T12:00:00.000Z');
  expect(times).toEqual([...new Set(times)].sort());
}

describe('progressJourney', () => {
  const events = progressJourney(input());

  it('enters each stage up to the goal, finishes the form step by step, withdraws and submits again', () => {
    expectValid(events);
    const steps = events.map(({ payload }) => payload).map((payload) =>
      'state_action' in payload ? [payload.stage_key, payload.state_action] : 'current_section_key' in payload ? payload.completed_section_keys?.length : payload);
    const before = progressTenant.stages.slice(0, progressTenant.stages.findIndex(({ isPrimaryGoal }) => isPrimaryGoal));
    expect(steps).toEqual([
      ...before.flatMap(({ key, sections }) => [[key, 'entered'], ...sections.map((_, index) => index + 1)]),
      [goalOf(progressTenant), 'entered'], [goalOf(progressTenant), 'withdrawn'], [goalOf(progressTenant), 'resubmitted'],
    ]);
  });

  it('is what the lifecycle adapter of that origin reports for the same steps', () => {
    const sectionKeys = progressTenant.stages.flatMap(({ sections }) => sections.map(({ key }) => key));
    const saved = sectionKeys.map((_, index): HiveLifecycleChange => ({
      kind: 'section_saved', completedSectionKeys: sectionKeys.slice(0, index + 1), currentSectionKey: sectionKeys[index + 1] ?? null,
    }));
    const lifecycle: HiveLifecycleChange[] = [
      { kind: 'account_created' }, { kind: 'draft_started' }, ...saved, { kind: 'submitted' }, { kind: 'withdrawn' }, { kind: 'resubmitted' },
    ];
    const map = createHiveLifecycleMapper({ config: originConfig(progressTenant), subjectKeys, sectionKeys });
    const reported = lifecycle.flatMap((change, index) =>
      map({ originUserId: 'user-42', occurredAt: new Date(startAt.getTime() + index * 3_600_000), change }));
    const comparable = (list: EventEnvelope[]) => list.map(({ event_id: _id, payload, ...event }) => ({ ...event, payload: { is_returning: null, ...payload } }));
    expect(comparable(reported)).toEqual(comparable(events));
  });

  it('refuses a tenant without progress', () => {
    expect(() => progressJourney(input(repeatTenant))).toThrow(RangeError);
  });
});

describe('repeatableJourney', () => {
  it('reaches the goal twice and refunds the second time', () => {
    const events = repeatableJourney(input(repeatTenant));
    expectValid(events);
    const goal = goalOf(repeatTenant);
    const refund = repeatTenant.stages.at(-1)?.key;
    expect(refund).not.toBe(goal);
    expect(events.map(({ payload }) => payload)).toEqual([
      expect.objectContaining({ stage_key: goal, state_action: 'entered', instance_key: 'order-1' }),
      expect.objectContaining({ stage_key: goal, state_action: 'entered', instance_key: 'order-2' }),
      expect.objectContaining({ stage_key: goal, state_action: 'reversed', instance_key: 'order-2' }),
      expect.objectContaining({ stage_key: refund, state_action: 'entered', instance_key: 'order-2' }),
    ]);
    expect(new Set(events.map(({ provenance }) => provenance))).toEqual(new Set([repeatTenant.manifest.data_provenance_class]));
  });

  it('refuses a tenant whose goal is reached once', () => {
    expect(() => repeatableJourney(input())).toThrow(RangeError);
    expect(() => repeatableJourney(input(loadTenant(SIMULATED_TENANTS.hostCollision)))).toThrow(RangeError);
  });
});
