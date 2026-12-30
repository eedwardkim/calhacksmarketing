import {
  APPLICANT_LINKAGE_TTL_MONTHS, ATTRIBUTION_RUN_PURGE_DAYS, COOKIE_TTL_S, EVENT_RETENTION_MONTHS, LINKEDIN_ORG_TTL_D, LINKEDIN_PAGE_TTL_D,
  LINKEDIN_POST_TTL_D, MESSAGE_HASH_TTL_D,
} from '@waggle/contracts/constants';

const DAY_S = 86_400;

/** The retention matrix of V3 §5.4. These are the rules only: nothing here says when a purge last ran. */
export const RETENTION: readonly { data: string; kept: string }[] = [
  { data: 'Raw IP addresses', kept: 'Never stored' },
  { data: 'Link cookie and login state', kept: `${COOKIE_TTL_S / DAY_S} days, or until sign-in links the visit, sign-out or opt-out` },
  { data: 'Body of a failed webhook call', kept: '0 seconds' },
  { data: 'Redacted raw payloads and message ID hashes', kept: `${MESSAGE_HASH_TTL_D} days` },
  { data: 'Edge clicks and origin arrivals', kept: `${EVENT_RETENTION_MONTHS} months` },
  {
    data: 'Link between a person and their visits',
    kept: `${APPLICANT_LINKAGE_TTL_MONTHS} months after the program ends, or at most 30 days after an erasure request`,
  },
  { data: 'Contact leads', kept: 'Until consent is withdrawn, or 24 months after the last activity' },
  { data: 'LinkedIn organization profile, with every copy', kept: `${LINKEDIN_ORG_TTL_D} days` },
  { data: 'LinkedIn posts and their metadata, with every copy', kept: `${LINKEDIN_POST_TTL_D} days` },
  { data: 'LinkedIn page administration, with every copy', kept: `${LINKEDIN_PAGE_TTL_D} days` },
  { data: 'LinkedIn member data', kept: 'Never imported' },
  { data: 'CSV files from your team and totals that are not from LinkedIn', kept: 'No limit' },
  { data: 'Superseded or failed attribution runs, with their credits', kept: `${ATTRIBUTION_RUN_PURGE_DAYS} days` },
  { data: 'Active, committed and running attribution runs', kept: 'Not deleted' },
];
