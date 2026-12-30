// The review-window mutex of V3 §5.2, word for word in its outcomes. roles.test.ts compares the
// contact data columns with the access check that the API really runs.

export type Outcome = 'allowed' | 'denied' | 'blocked' | 'not_applicable';

export interface TruthCell {
  outcome: Outcome;
  detail?: string;
}

export interface TruthRow {
  roles: string;
  /** What the person may do with roles, and with contact data in the incomplete view: read, export, remind. */
  closed: { grants: TruthCell; contacts: TruthCell };
  open: { grants: TruthCell; contacts: TruthCell };
}

const NOT_APPLICABLE: TruthCell = { outcome: 'not_applicable' };
const LOCKED: TruthCell = { outcome: 'denied', detail: '403 review_window_active' };
const AGGREGATE_ONLY: TruthCell = { outcome: 'denied', detail: '403, aggregate numbers only' };
const OUTREACH: TruthCell = {
  outcome: 'allowed',
  detail: 'Read, and remind with a sign-in of the last 5 minutes. Export only if the outreach role includes it, with a sign-in of the last 15 minutes.',
};
const NO_REVIEWER: TruthCell = { outcome: 'blocked', detail: 'Cannot add reviewer on this program (23514)' };

export const TRUTH_TABLE: readonly TruthRow[] = [
  {
    roles: 'Owner or admin only, without outreach or reviewer',
    closed: { grants: { outcome: 'allowed', detail: 'With a sign-in of the last 5 minutes' }, contacts: AGGREGATE_ONLY },
    open: { grants: { outcome: 'allowed', detail: 'Except granting themselves both outreach and reviewer' }, contacts: LOCKED },
  },
  {
    roles: 'Owner or admin with an explicit outreach role, without reviewer',
    closed: { grants: { outcome: 'allowed' }, contacts: OUTREACH },
    open: { grants: NO_REVIEWER, contacts: LOCKED },
  },
  {
    roles: 'Outreach only, without reviewer',
    closed: { grants: NOT_APPLICABLE, contacts: OUTREACH },
    open: { grants: NO_REVIEWER, contacts: LOCKED },
  },
  {
    roles: 'Reviewer only, without outreach or contact export',
    closed: { grants: NOT_APPLICABLE, contacts: AGGREGATE_ONLY },
    open: { grants: { outcome: 'blocked', detail: 'Cannot add outreach or contact export (23514)' }, contacts: LOCKED },
  },
  {
    roles: 'Both outreach and reviewer, through any mix of organization and program roles',
    closed: {
      grants: { outcome: 'allowed', detail: 'With a warning before the review opens' },
      contacts: { outcome: 'denied', detail: '403, remove one of the two roles first' },
    },
    open: {
      grants: { outcome: 'blocked', detail: 'Refused (23514). The review window cannot open until one of the two roles is removed.' },
      contacts: LOCKED,
    },
  },
  {
    roles: 'Marketer, analyst, volunteer or partner',
    closed: { grants: NOT_APPLICABLE, contacts: { outcome: 'denied', detail: '403, aggregate numbers only where the role allows them' } },
    open: { grants: NOT_APPLICABLE, contacts: LOCKED },
  },
];

export const OUTCOMES: Readonly<Record<Outcome, { label: string; tone: 'measured' | 'error' | 'unavailable' }>> = {
  allowed: { label: 'Allowed', tone: 'measured' },
  denied: { label: 'Denied', tone: 'error' },
  blocked: { label: 'Blocked', tone: 'error' },
  not_applicable: { label: 'Not applicable', tone: 'unavailable' },
};
