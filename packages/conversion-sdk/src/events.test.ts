import { EventEnvelopeSchema, type SubjectHmacKeyring } from '@waggle/contracts';
import { describe, expect, it } from 'vitest';
import { createEventBuilders } from './events';
import { deriveExternalSubjectId } from './subject';
import { keyEntry, programConfig } from './testing/fixtures';
import { FULL_MANIFEST } from './testing/origin';

const RUN_ID = '01940000-0000-7000-8000-0000000000b1';
const occurredAt = new Date('2026-10-01T12:00:00.000Z');
const subjectKeys: SubjectHmacKeyring = { active_version: 'v2', keys: { v1: keyEntry(), v2: keyEntry() } };
const config = programConfig({ manifest: { ...FULL_MANIFEST, data_provenance_class: 'first_party' } });
const events = createEventBuilders({ config, subjectKeys });
const who = { originUserId: 'user-42', occurredAt };
const subjectOf = (id: string, version?: string) => deriveExternalSubjectId(subjectKeys, 'origin.example', id, version).externalSubjectId;
const subject = { identity_namespace: 'origin.example', external_subject_id: subjectOf('user-42'), hmac_key_version: 2 };

describe('event builders', () => {
  const totals = {
    day: '2026-09-30', timezone: 'Europe/Berlin', arrivals_count: 12, binds_count: 7, opt_outs_count: 1,
    stage_counts: { submitted: { entered: 4, active: 3, withdrawn: 1, reversed: 0 } },
    error_counts: { invalid_ref: 0, expired_ref: 0, retired_ref: 2, outbox_error: 0, rate_limited: 0 },
  };
  const stage = { stage_key: 'submitted', state_action: 'entered', completed_section_keys: ['about'], inline_ref: { ref: null, utm: { source: 'news' } } } as const;
  const progress = { stage_key: 'submitted', completed_section_keys: ['about'], last_active_at: '2026-10-01T11:00:00Z' };
  const reminder = { campaign_key: 'final-call', run_id: RUN_ID, arm: 'holdout' } as const;

  it.each([
    ['stage.entered', events.stageEntered({ ...who, referrerOriginUserId: 'user-7', payload: { ...stage, completed_section_keys: ['about'] } }), { ...stage, ...subject, referrer_subject_id: subjectOf('user-7') }],
    ['stage.progress', events.stageProgress({ ...who, payload: progress }), { ...progress, ...subject }],
    ['daily_totals', events.dailyTotals({ occurredAt, payload: totals }), totals],
    ['reminder.assigned', events.reminderAssigned({ ...who, payload: reminder }), { ...reminder, ...subject }],
  ])('%s is a valid envelope with a pseudonymous subject', (event_type, event, payload) => {
    expect(event).toEqual({
      event_id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
      event_type, occurred_at: '2026-10-01T12:00:00.000Z', provenance: 'first_party', payload,
    });
    expect(EventEnvelopeSchema.safeParse(event).success).toBe(true);
    expect(JSON.stringify(event)).not.toMatch(/user-42|user-7/);
  });

  it('reports a deletion under every id the person ever had', () => {
    const deleted = events.subjectDeleted({ ...who, payload: { reason: 'erased', requested_at: '2026-10-01T11:59:00Z' } });
    expect(deleted.map(({ payload }) => payload)).toEqual([
      { ...subject, reason: 'erased', requested_at: '2026-10-01T11:59:00Z' },
      { ...subject, external_subject_id: subjectOf('user-42', 'v1'), hmac_key_version: 1, reason: 'erased', requested_at: '2026-10-01T11:59:00Z' },
    ]);
    expect(new Set(deleted.map(({ event_id }) => event_id)).size).toBe(2);
  });

  it('leaves the referrer empty when there is none', () => {
    expect(events.stageEntered({ ...who, payload: stage as never }).payload).toMatchObject({ referrer_subject_id: null });
  });

  it('refuses what core would refuse, before it reaches the outbox', () => {
    expect(() => events.stageEntered({ ...who, payload: { stage_key: '', state_action: 'entered' } })).toThrow();
    expect(() => events.stageEntered({ ...who, payload: { stage_key: 'submitted', state_action: 'entered', answers: [] } as never })).toThrow();
    expect(() => events.stageEntered({ ...who, payload: { stage_key: 'submitted', state_action: 'entered', self_reported_source: 'x'.repeat(257) } })).toThrow();
    expect(() => events.stageProgress({ ...who, originUserId: 'person@example.invalid', payload: progress })).toThrow(RangeError);
  });

  it('does not let a payload replace the derived subject', () => {
    const event = events.stageProgress({ ...who, payload: { ...progress, external_subject_id: 'someone-else' } as never });
    expect(event.payload).toMatchObject(subject);
  });
});

describe('provenance', () => {
  it.each(['first_party', 'origin_measured', 'client_supplied'] as const)('%s comes from the manifest of the connector', (data_provenance_class) => {
    const builders = createEventBuilders({ config: { ...config, manifest: { ...FULL_MANIFEST, data_provenance_class } }, subjectKeys });
    expect(builders.stageEntered({ ...who, payload: { stage_key: 'submitted', state_action: 'entered' } }).provenance).toBe(data_provenance_class);
  });

  it('refuses a connector whose data comes from a platform', () => {
    const manifest = { ...FULL_MANIFEST, data_provenance_class: 'platform_reported' } as const;
    expect(() => createEventBuilders({ config: { ...config, manifest }, subjectKeys })).toThrow('platform_reported');
  });
});
