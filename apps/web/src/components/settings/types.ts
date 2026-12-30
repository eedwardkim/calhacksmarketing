import type { FrozenConnectorManifest } from '@waggle/connector-sdk';

/** What the server lets the person do. The API checks all of it again. */
export interface SettingsPermissions {
  /** Owner or admin of the organization itself: connections, API keys, new programs and organization-wide roles. */
  manageOrganization: boolean;
  /** Reads every program. Somebody with grants only reads the programs they were given. */
  listPrograms: boolean;
  readAudit: boolean;
  /** Programs whose settings this person may change. */
  adminProgramIds: string[];
  /** Owner or admin of the selected program. */
  manageProgram: boolean;
  /** Owner, admin or marketer of the selected program: stages, tags and costs. */
  editProgram: boolean;
  grantOwner: boolean;
}

export interface SettingsProgram {
  id: string;
  name: string;
  currency: string;
}

/** A connector type of this installation. Its manifest is the most that a connection may claim. */
export interface ConnectorType {
  type: string;
  /** Receives delivery events only, so every capability stays off. */
  deliveryOnly: boolean;
  manifest: FrozenConnectorManifest;
}
