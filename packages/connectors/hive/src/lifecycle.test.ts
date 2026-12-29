import { type EventEnvelope, EventEnvelopeSchema, type SubjectHmacKeyring } from '@waggle/contracts';
import { deriveExternalSubjectId } from '@waggle/conversion-sdk';
import { describe, expect, it } from 'vitest';
import tenant from '../../../../infra/fixtures/golden/org_hive_demo.json';
import { createHiveLifecycleMapper, type HiveLifecycleChange } from './lifecycle';
import { hiveOriginConfig } from './origin-config';

function keyEntry() {
  const key_b64 = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  return { key_b64, valid_from: '2026-01-01T00:00:00Z', verify_until: null };
}

function columns(table: string, column: string): string[] {
  return tenant.tables
    .flatMap((entry) => (entry.table === table ? (entry.rows as Record<string, unknown>[]) : []))
    .map((row) => String(row[column]));
}

const sectionKeys = columns('program_stage_section', 'section_key');
const subjectKeys: SubjectHmacKeyring = { active_version: 'v2', keys: { v1: keyEntry(), v2: keyEntry() } };
const config = hiveOriginConfig({
  orgId: tenant.org_id,
  programId: '01940000-0000-7000-8002-000000000001',
  programKey: 'spring-launch',
  identityNamespace: 'origin',
  privacyMode: 'M1',
  cookieMode: 'off',
});
const map = createHiveLifecycleMapper({ config, subjectKeys, sectionKeys });

const occurredAt = new Date('2026-10-01T12:00:00.000Z');
const report = (change: HiveLifecycleChange, originUserId = 'user-42') => map({ originUserId, occurredAt, change });
const subjectOf = (id: string, version?: string) => deriveExternalSubjectId(subjectKeys, 'origin', id, version).externalSubjectId;
const summary = ({ event_type, payload }: EventEnvelope) => ({ event_type, ...payload });

const PROGRESS = { kind: 'section_saved', completedSectionKeys: sectionKeys.slice(0, 2), currentSectionKey: sectionKeys[2] ?? null } as const;

describe('createHiveLifecycleMapper', () => {
  it.each([
    ['account_created', 'account_created', 'entered'],
    ['draft_started', 'started', 'entered'],
    ['submitted', 'submitted', 'entered'],
    ['withdrawn', 'submitted', 'withdrawn'],
    ['resubmitted', 'submitted', 'resubmitted'],
    ['checked_in', 'checked_in', 'entered'],
  ] as const)('%s becomes stage %s, %s', (kind, stage_key, state_action) => {
    const events = report({ kind });
    expect(events.map(summary)).toEqual([
      expect.objectContaining({ event_type: 'stage.entered', stage_key, state_action, external_subject_id: subjectOf('user-42') }),
    ]);
    expect(columns('program_stage', 'key')).toContain(stage_key);
    expect(EventEnvelopeSchema.parse(events[0])).toEqual(events[0]);
  });

  it('reports who came back and who referred them, by pseudonym', () => {
    const [event] = report({ kind: 'account_created', isReturning: true, referrerOriginUserId: 'user-7' });
    expect(event?.payload).toMatchObject({ is_returning: true, referrer_subject_id: subjectOf('user-7') });
    expect(report({ kind: 'account_created' })[0]?.payload).toMatchObject({ is_returning: null, referrer_subject_id: null });
  });

  it('reports all completed sections of the draft', () => {
    expect(report(PROGRESS).map(summary)).toEqual([{
      event_type: 'stage.progress',
      identity_namespace: 'origin', external_subject_id: subjectOf('user-42'), hmac_key_version: 2,
      stage_key: 'started', completed_section_keys: sectionKeys.slice(0, 2), current_section_key: sectionKeys[2],
      last_active_at: '2026-10-01T12:00:00.000Z',
    }]);
    expect(report({ ...PROGRESS, completedSectionKeys: sectionKeys, currentSectionKey: null })[0]?.payload).toMatchObject({ current_section_key: null });
  });

  it.each([['account_deleted', 'erased'], ['tracking_opted_out', 'opt_out']] as const)('%s names the person under every key version', (kind, reason) => {
    const events = report({ kind });
    expect(events.map(({ payload }) => payload)).toEqual([2, 1].map((version) => ({
      identity_namespace: 'origin', external_subject_id: subjectOf('user-42', `v${version}`), hmac_key_version: version,
      reason, requested_at: '2026-10-01T12:00:00.000Z',
    })));
  });

  it('refuses text that is not a section key, without repeating it', () => {
    const text = 'I want to build something for my family';
    for (const change of [{ ...PROGRESS, completedSectionKeys: [text] }, { ...PROGRESS, currentSectionKey: text }]) {
      expect(() => report(change)).toThrow(new RangeError('unknown section key'));
    }
  });

  it('never passes on answers, scores or files that travel along with a change', () => {
    const content = { answers: { why: 'private answer' }, score: 'private score', resumeUrl: 'private file', email: 'person@example.invalid' };
    const kinds = ['account_created', 'draft_started', 'submitted', 'withdrawn', 'resubmitted', 'checked_in', 'account_deleted', 'tracking_opted_out'] as const;
    const events = [PROGRESS, ...kinds.map((kind) => ({ kind }))].flatMap((change) => report({ ...change, ...content }));
    expect(events).toHaveLength(11);
    expect(JSON.stringify(events)).not.toMatch(/private|resumeUrl|score|answers|person@|user-42/);
  });

  it('refuses an email address as the user id', () => {
    expect(() => report({ kind: 'submitted' }, 'person@example.invalid')).toThrow(RangeError);
  });
});
