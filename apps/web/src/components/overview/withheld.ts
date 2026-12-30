import { SMALL_SAMPLE_SUPPRESS_N } from '@waggle/contracts/constants';
import type { SuppressedRow } from '@waggle/contracts/domain';

/** Why an aggregate view leaves a number out (V3 §6). */
export type WithheldReason = Extract<SuppressedRow, { suppressed: true }>['reason'];

export const WITHHELD: Record<WithheldReason, string> = {
  small_sample: `Insufficient sample (n < ${SMALL_SAMPLE_SUPPRESS_N})`,
  complementary: 'Not shown, because it would reveal a smaller group',
};

export const WITHHELD_NOTE = `A dash means that fewer than ${SMALL_SAMPLE_SUPPRESS_N} people are behind a number, or that it would reveal a smaller group.`;
