import type { TabLink } from '@waggle/ui';
import { programHref } from '../shell/hrefs';

export const LEARNINGS_TABS = [
  { key: 'retention', label: 'Retention & Referrals' },
  { key: 'creative', label: 'Creative Tags' },
  { key: 'seal', label: 'Cycle Seal' },
] as const;
export type LearningsTab = (typeof LEARNINGS_TABS)[number]['key'];

/** Anything else than a known tab opens the first one. */
export function learningsTabOf(value: string | undefined): LearningsTab {
  return LEARNINGS_TABS.find(({ key }) => key === value)?.key ?? 'retention';
}

export const learningsTabLinks = (programId: string, orgParam: string | null, current: LearningsTab): TabLink[] =>
  LEARNINGS_TABS.map(({ key, label }) => ({ href: programHref(programId, 'learnings', orgParam, { tab: key }), label, current: key === current }));
