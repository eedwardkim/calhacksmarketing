import { type ConnectionSettings, ConnectionSettingsSchema, type ProgramSettings, ProgramSettingsSchema } from '@waggle/contracts/dtos';
import { DISABLED_MANIFEST, type FrozenConnectorManifest, webhookGenericConnector } from '@waggle/connector-sdk';
import type { ConnectorCapabilityManifest } from '@waggle/contracts/manifest';
import type { CostEntry } from './costs/cost-entries';
import type { ConnectorType, SettingsPermissions, SettingsProgram } from './types';

// Test support. Rows pass the schema of the contract, so no test relies on something the API would never send.

const id = (group: string, n = 1) => `01940000-0000-7000-${group}-${String(n).padStart(12, '0')}`;
export const ORG_ID = id('8000');
export const USER_ID = id('8001');
export const OTHER_USER_ID = id('8001', 2);
export const PROGRAM_ID = id('8002');
export const BUCKET_ID = id('8004');
export const LINK_ID = id('8006');

export const PROGRAMS: SettingsProgram[] = [
  { id: PROGRAM_ID, name: 'Spring', currency: 'EUR' },
  { id: id('8002', 2), name: 'Autumn', currency: 'USD' },
];

export const EVERYTHING: SettingsPermissions = {
  manageOrganization: true, listPrograms: true, readAudit: true, adminProgramIds: PROGRAMS.map((program) => program.id), manageProgram: true, editProgram: true,
  grantOwner: true,
};
export const NOTHING: SettingsPermissions = {
  manageOrganization: false, listPrograms: true, readAudit: false, adminProgramIds: [], manageProgram: false, editProgram: false, grantOwner: false,
};

export const programSettings = (patch: Partial<ProgramSettings> = {}): ProgramSettings =>
  ProgramSettingsSchema.parse({
    id: PROGRAM_ID, slug: 'spring', name: 'Spring', series_key: null, timezone: 'Europe/Berlin', currency: 'EUR', default_labor_rate_cents: null,
    privacy_mode: 'M0', cookie_mode: 'off', allow_bare_fallback: true, current_state: 'open', review_window_active: false, decision_blindness_enabled: false,
    audience_age_policy: 'adult_18_plus', privacy_policy_approved_at: null, privacy_policy_version: null, program_end_at: '2026-12-31T23:59:30.000Z', ...patch,
  });

export const thaw = (manifest: FrozenConnectorManifest) => structuredClone(manifest) as ConnectorCapabilityManifest;

export const connection = (patch: Partial<ConnectionSettings> = {}): ConnectionSettings =>
  ConnectionSettingsSchema.parse({
    id: id('8005'), program_id: PROGRAM_ID, connector_type: webhookGenericConnector.connectorType, display_name: 'Shop', status: 'active',
    capability_manifest: thaw(webhookGenericConnector.manifest), last_sync_at: null, last_test_status: null, last_test_at: null, last_error_class: null,
    secrets: [], ...patch,
  });

export const WEBHOOK: ConnectorType = { type: webhookGenericConnector.connectorType, deliveryOnly: false, manifest: webhookGenericConnector.manifest };
export const DELIVERY: ConnectorType = { type: 'delivery-events', deliveryOnly: true, manifest: DISABLED_MANIFEST };

export const costEntry = (patch: Partial<CostEntry> = {}): CostEntry => ({
  id: id('8008'), scope_kind: 'source_bucket', source_bucket_id: BUCKET_ID, placement_ref_id: null, campaign_id: null, drop_key: null,
  period_start: '2026-10-01', period_end: '2026-10-31', entry_kind: 'preset', allocation_mode: 'additive', replaces_preset: false, cash_cents: 12_050,
  labor_minutes: 0, labor_rate_cents_snapshot: null, in_kind_cents: 0, loaded_cents: 12_050, currency: 'EUR', status: 'active',
  provenance: 'client_supplied', note: null, ...patch,
});
