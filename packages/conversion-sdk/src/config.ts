import type { ConnectorCapabilityManifest, CookieMode, PrivacyMode } from '@waggle/contracts';

/**
 * Program settings that live with the origin. The signed registry snapshot leaves the last three out by
 * design, so a remote change can never switch tracking cookies on silently (V3 §3.2, §3.5).
 */
export interface OriginProgramConfig {
  orgId: string;
  programId: string;
  /** The immutable program.slug, used as program_key on the wire (V3 §4.1). */
  programKey: string;
  identityNamespace: string;
  manifest: Readonly<ConnectorCapabilityManifest>;
  privacyMode: PrivacyMode;
  cookieMode: CookieMode;
  allowBareFallback: boolean;
}
