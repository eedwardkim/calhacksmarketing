import { AuthGuardError, EXPORT_STEP_UP_MAX_AGE_S, STEP_UP_MUTATION_MAX_AGE_S } from '@waggle/contracts';
import type { Database } from '@waggle/db';
import type { Kysely } from 'kysely';
import { describe, expect, it } from 'vitest';
import { outreachDenial, type ProgramAccess } from './access';
import { createAuthGuardPort } from './guard';
import { syntheticAuthEnv } from './testing/harness';

describe('assertStepUp', () => {
  // The rule is pure, so no database is ever touched.
  const { assertStepUp } = createAuthGuardPort({ db: {} as Kysely<Database>, env: syntheticAuthEnv() });
  const now = 1_800_000_000;
  const code = (authTime: number, maxAge: number) => {
    try {
      assertStepUp(authTime, maxAge, now);
      return 'ok';
    } catch (error) {
      if (!(error instanceof AuthGuardError)) throw error;
      return `${error.status} ${error.code}`;
    }
  };

  it.each([
    ['mutation', STEP_UP_MUTATION_MAX_AGE_S, 300],
    ['export', EXPORT_STEP_UP_MAX_AGE_S, 900],
  ])('%s: accepts exactly the limit and nothing older', (_name, limit, seconds) => {
    expect(limit).toBe(seconds);
    expect(code(now, limit)).toBe('ok');
    expect(code(now - seconds, limit)).toBe('ok');
    expect(code(now - seconds - 1, limit)).toBe('403 step_up_required');
  });

  it('fails closed on a missing time and on a sign-in from the future', () => {
    expect(code(Number.NaN, 300)).toBe('403 step_up_required');
    expect(code(now + 300, 300)).toBe('ok'); // clock skew between replicas
    expect(code(now + 301, 300)).toBe('403 step_up_required');
  });
});

describe('outreachDenial', () => {
  const access = (rows: ProgramAccess['rows'], reviewWindowActive = false): ProgramAccess => ({ orgStatus: 'active', program: { reviewWindowActive }, rows });
  const outreach = { role: 'outreach', can_export_contacts: false } as const;

  it('honors the export flag only on an outreach row', () => {
    expect(outreachDenial(access([outreach, { role: 'marketer', can_export_contacts: true }]), true)).toBe('export_not_granted');
    expect(outreachDenial(access([{ ...outreach, can_export_contacts: true }]), true)).toBeNull();
  });

  it('denies a suspended organization and an unknown program', () => {
    expect(outreachDenial({ ...access([outreach]), orgStatus: 'suspended' }, false)).toBe('not_available');
    expect(outreachDenial({ ...access([outreach]), program: null }, false)).toBe('not_available');
  });

  it('does not reveal an open review window to someone without a role', () => {
    expect(outreachDenial(access([], true), false)).toBe('no_role');
  });
});
