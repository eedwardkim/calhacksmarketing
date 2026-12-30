import type { OutreachDenial } from '@waggle/auth/access';
import type { ConnectorCapabilityManifest } from '@waggle/contracts/manifest';

export interface GateInput {
  manifests: readonly Pick<ConnectorCapabilityManifest, 'supports_incomplete_pii_lookup'>[];
  /** Column "PII read" of V3 §5.2 for this person and program. */
  denial: OutreachDenial | null;
  exportDenial: OutreachDenial | null;
  binding: { status: 'bound'; supportsReminders: boolean } | { status: 'origin_binding_unset' | 'origin_binding_denied' };
}

export type Gate = { kind: 'aggregate_only'; reason: string } | { kind: 'people'; canExport: boolean; canRemind: boolean };

const DENIALS: Record<OutreachDenial, string> = {
  review_window_active: 'Only totals are shown. The review window is open, so contact data is blocked for every role until it closes.',
  role_conflict: 'Only totals are shown. You hold both the outreach and the reviewer role. One of them has to be removed first.',
  no_outreach_role: 'Only totals are shown. Contact data needs the outreach role, which no other role includes, not even owner or admin.',
  no_role: 'Only totals are shown. Contact data needs the outreach role.',
  export_not_granted: 'Only totals are shown. Contact data needs the outreach role.',
  not_available: 'Only totals are shown. Contact data is not available for this program.',
};

/**
 * States 2 to 4 of V3 §7.2. State 1, no stage progress at all, never gets here. This only decides what the
 * page offers: the routes check everything again on every call.
 */
export function decideGate({ manifests, denial, exportDenial, binding }: GateInput): Gate {
  const aggregateOnly = (reason: string): Gate => ({ kind: 'aggregate_only', reason });
  // First, because no role could change it.
  if (!manifests.some((manifest) => manifest.supports_incomplete_pii_lookup)) {
    return aggregateOnly('Only totals are shown. The connector of this program does not offer a participant lookup.');
  }
  if (denial) return aggregateOnly(DENIALS[denial]);
  if (binding.status !== 'bound') return aggregateOnly('Live participant lookup is not bound to an approved origin connection for this program.');
  return { kind: 'people', canExport: exportDenial === null, canRemind: binding.supportsReminders };
}
