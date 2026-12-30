import { AUDIENCE_AGE_POLICIES, AUDIT_ACTIONS, COOKIE_MODES, PRIVACY_MODES } from '@waggle/contracts/enums';
import { ProgramSettingsSchema } from '@waggle/contracts/dtos';
import { describe, expect, it } from 'vitest';
import { programSettings } from '../testing';
import { actorOf, AUDIT_ACTION_LABELS, detailsOf } from './audit-entries';
import { privacyFields, privacyPatchBody, withAllowedModes } from './privacy-form';
import { RETENTION } from './retention';

const program = programSettings();
const fields = privacyFields(program);

describe('withAllowedModes', () => {
  it('only ever leaves modes that the contract accepts', () => {
    for (const audience_age_policy of AUDIENCE_AGE_POLICIES) {
      for (const privacy_mode of PRIVACY_MODES) {
        for (const cookie_mode of COOKIE_MODES) {
          const allowed = withAllowedModes({ ...fields, audience_age_policy, privacy_mode, cookie_mode });
          const { privacy_mode: mode, cookie_mode: cookies } = allowed;
          expect(ProgramSettingsSchema.safeParse({ ...program, audience_age_policy, privacy_mode: mode, cookie_mode: cookies }).success).toBe(true);
          if (audience_age_policy !== 'under_18_forced_m0') expect(mode).toBe(privacy_mode);
        }
      }
    }
  });

  it('starts M2 with the consent question and ends the cookies with M2', () => {
    expect(withAllowedModes({ ...fields, privacy_mode: 'M2' })).toMatchObject({ cookie_mode: 'consent_gated' });
    expect(withAllowedModes({ ...fields, privacy_mode: 'M1', cookie_mode: 'on' })).toMatchObject({ cookie_mode: 'off' });
  });
});

describe('privacyPatchBody', () => {
  it('sends only what changed', () => {
    expect(privacyPatchBody(program, fields)).toMatchObject({ ok: false, errors: {} });
    expect(privacyPatchBody(program, { ...fields, review_window_active: true })).toEqual({ ok: true, body: { review_window_active: true } });
    expect(privacyPatchBody(program, { ...fields, privacy_policy_version: '3', privacy_policy_approved_at: '2026-09-01T08:00' })).toEqual({
      ok: true, body: { privacy_policy_version: '3', privacy_policy_approved_at: '2026-09-01T08:00:00Z' },
    });
  });
});

describe('the retention schedule', () => {
  const kept = (data: string) => RETENTION.find((row) => row.data.startsWith(data))?.kept;

  it('has the periods of the specification', () => {
    expect(kept('Raw IP')).toBe('Never stored');
    expect(kept('Link cookie')).toMatch(/^60 days/);
    expect(kept('Body of a failed webhook')).toBe('0 seconds');
    expect(kept('Redacted raw payloads')).toBe('30 days');
    expect(kept('Edge clicks')).toBe('13 months');
    expect(kept('Link between a person')).toMatch(/^24 months after the program ends/);
    expect(kept('Contact leads')).toMatch(/24 months/);
    expect(['organization', 'posts', 'page', 'member'].map((kind) => kept(`LinkedIn ${kind}`))).toEqual(['56 days', '180 days', '365 days', 'Never imported']);
    expect(kept('CSV files')).toBe('No limit');
    expect(kept('Superseded or failed attribution runs')).toBe('30 days');
    expect(kept('Active, committed and running')).toBe('Not deleted');
  });

  it('claims nothing about when a purge ran', () => {
    expect(JSON.stringify(RETENTION)).not.toMatch(/last run|last purge|\d{4}-\d{2}/i);
  });
});

describe('audit entries', () => {
  it('has words for every action', () => {
    expect(Object.keys(AUDIT_ACTION_LABELS).sort()).toEqual([...AUDIT_ACTIONS].sort());
  });

  it('names the actor by kind and id', () => {
    const nobody = { actor_user_id: null, actor_api_key_id: null };
    expect(actorOf({ ...nobody, actor_type: 'user', actor_user_id: 'u' })).toBe('User u');
    expect(actorOf({ ...nobody, actor_type: 'api_key', actor_api_key_id: 'k' })).toBe('API key k');
    expect(actorOf({ ...nobody, actor_type: 'system' })).toBe('System');
  });

  it('shows metadata as it was logged', () => {
    expect(detailsOf({ reason: 'updated', metadata: { from: null, to: true, fields: ['a', 'b'], mode: 'M1' } })).toBe(
      'reason: updated, from: null, to: true, fields: ["a","b"], mode: M1',
    );
    expect(detailsOf({ reason: null, metadata: {} })).toBe('');
  });
});
