import { type Density, Empty, Section, TabLinks } from '@waggle/ui';
import type { ReactNode } from 'react';
import { appHref } from '../shell/hrefs';
import { ConnectionsTab } from './connections/connections-tab';
import { CostsTab } from './costs/costs-tab';
import { DisplayTab } from './display/display-tab';
import { type OrganizationProfile, OrganizationTab } from './organization/organization-tab';
import { PermissionRequired } from './permission-required';
import { AuditSection } from './privacy/audit-section';
import { PrivacySection } from './privacy/privacy-section';
import { RetentionSection } from './privacy/retention-section';
import { RolesTab } from './roles/roles-tab';
import { TruthTableSection } from './roles/truth-table-section';
import { StagesTab } from './stages/stages-tab';
import { SETTINGS_TABS, type SettingsTab, type SettingsTabKey } from './tabs';
import { TagsTab } from './tags/tags-tab';
import type { ConnectorType, SettingsPermissions, SettingsProgram } from './types';

export interface SettingsViewProps {
  tab: SettingsTab;
  orgParam: string | null;
  userId: string;
  organization: OrganizationProfile;
  programs: readonly SettingsProgram[];
  /** The selected program, or the first one. Null while the organization has none. */
  program: SettingsProgram | null;
  permissions: SettingsPermissions;
  connectorTypes: readonly ConnectorType[];
  density: Density;
}

export function SettingsView(props: SettingsViewProps) {
  const { tab, orgParam, programs, program, permissions } = props;
  const href = (key: SettingsTabKey, programId = program?.id) => appHref('/settings', orgParam, { tab: key, program_id: programId });
  // Without organization-wide rights, roles are managed one program at a time.
  const perProgram = tab.perProgram || (tab.key === 'roles' && !permissions.manageOrganization);
  return (
    <>
      <TabLinks label="Settings" page items={SETTINGS_TABS.map(({ key, label }) => ({ href: href(key), label, current: key === tab.key }))} />
      {perProgram && programs.length > 0 ? (
        <TabLinks label="Program" items={programs.map(({ id, name }) => ({ href: href(tab.key, id), label: name, current: id === program?.id }))} />
      ) : null}
      <TabContent {...props} />
    </>
  );
}

function TabContent({ tab, orgParam, userId, organization, programs, program, permissions, connectorTypes, density }: SettingsViewProps) {
  const orgId = organization.id;
  switch (tab.key) {
    case 'organization':
      return (
        <OrganizationTab
          organization={organization} orgParam={orgParam} programs={programs} selectedId={program?.id ?? null} permissions={permissions}
        />
      );
    case 'stages':
      return program ? <StagesTab orgId={orgId} programId={program.id} canEdit={permissions.editProgram} /> : <NoProgram title="Stages" />;
    case 'tags':
      return program ? <TagsTab orgId={orgId} programId={program.id} canEdit={permissions.editProgram} /> : <NoProgram title="Tags" />;
    case 'costs':
      return program ? <CostsTab orgId={orgId} program={program} canEdit={permissions.editProgram} /> : <NoProgram title="Cost presets and actuals" />;
    case 'connectors':
      return permissions.manageOrganization ? <ConnectionsTab orgId={orgId} programs={programs} types={connectorTypes} /> : (
        <Refused title="Connections and API keys" roles="Only owners and admins of the organization" action="see and change connections and API keys" />
      );
    case 'roles':
      return (
        <>
          {permissions.manageOrganization || (permissions.manageProgram && program) ? (
            <RolesTab
              orgId={orgId} userId={userId} programs={programs} grantOwner={permissions.grantOwner}
              onlyProgramId={permissions.manageOrganization ? null : (program?.id ?? null)}
            />
          ) : <Refused title="Roles" roles="Only owners and admins" action="see and change roles" />}
          <TruthTableSection />
        </>
      );
    case 'privacy':
      return (
        <>
          {program ? <PrivacySection orgId={orgId} programId={program.id} canManage={permissions.manageProgram} /> : <NoProgram title="Privacy" />}
          <RetentionSection />
          {permissions.readAudit ? <AuditSection orgId={orgId} /> : (
            <Refused title="Audit log" roles="Only owners, admins and analysts of the organization" action="read the audit log" />
          )}
        </>
      );
    case 'display':
      return <DisplayTab density={density} />;
  }
}

function Refused({ title, roles, action }: { title: string; roles: string; action: string }): ReactNode {
  return <Section title={title}><PermissionRequired roles={roles} action={action} /></Section>;
}

function NoProgram({ title }: { title: string }): ReactNode {
  return <Section title={title}><Empty>There is no program yet. Create one under Organization & Programs first.</Empty></Section>;
}
