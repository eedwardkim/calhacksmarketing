import { CookieModeSchema, IdentityNamespaceSchema, PrivacyModeSchema, UuidSchema } from '@waggle/contracts';
import type { OriginProgramConfig } from '@waggle/conversion-sdk';
import { z } from 'zod';
import { hiveConnector } from './index';

// Runs inside the origin. The package index leaves this module out, because core imports the index for the
// manifest alone and has no use for the SDK.

/** What the manifest cannot say: which program this is, and the policy that only the origin may change. */
export const HiveProgramPolicySchema = z
  .strictObject({
    orgId: UuidSchema,
    programId: UuidSchema,
    /** The immutable program.slug. */
    programKey: z.string().min(1),
    identityNamespace: IdentityNamespaceSchema,
    privacyMode: PrivacyModeSchema,
    cookieMode: CookieModeSchema,
    allowBareFallback: z.boolean().default(true),
  })
  // The database of core enforces the same pairs, but it never sees what the origin has configured (V3 §3.3).
  .refine(({ privacyMode, cookieMode }) => (privacyMode === 'M2') === (cookieMode !== 'off'), {
    message: 'cookie_mode_contradicts_privacy_mode',
    path: ['cookieMode'],
  });
export type HiveProgramPolicy = z.input<typeof HiveProgramPolicySchema>;

/** Throws at startup on a policy that would lose attribution, or set a cookie, without anybody noticing. */
export function hiveOriginConfig(policy: HiveProgramPolicy): OriginProgramConfig {
  const { manifest } = hiveConnector;
  return {
    ...HiveProgramPolicySchema.parse(policy),
    manifest: { ...manifest, required_retention_rules: [...manifest.required_retention_rules] },
  };
}
