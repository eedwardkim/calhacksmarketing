/** Cookie headers, by who they sign in. They only work on this run's scratch database. */
export interface Sessions {
  owner: string;
  otherOwner: string;
  outreach: string;
  /** The same person, but the sign-in is too old for an export. */
  outreachStale: string;
  both: string;
}

export const SESSIONS_VARIABLE = 'WAGGLE_E2E_SESSIONS';
