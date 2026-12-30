import { Facts, Section, Status } from '@waggle/ui';
import type { SettingsPermissions, SettingsProgram } from '../types';
import { Programs } from './programs';

export interface OrganizationProfile {
  id: string;
  slug: string;
  name: string;
  status: 'active' | 'suspended';
}

interface OrganizationTabProps {
  organization: OrganizationProfile;
  orgParam: string | null;
  programs: readonly SettingsProgram[];
  selectedId: string | null;
  permissions: SettingsPermissions;
}

export function OrganizationTab({ organization, ...programs }: OrganizationTabProps) {
  const { id, slug, name, status } = organization;
  return (
    <>
      <Section title="Organization profile">
        <Facts
          items={[
            ['Name', name],
            ['Slug', <span key="slug" className="wg-mono">{slug}</span>],
            ['Organization ID', <span key="id" className="wg-mono">{id}</span>],
            ['Status', status === 'active' ? <Status key="status" tone="measured">Active</Status> : <Status key="status" tone="error">Suspended</Status>],
          ]}
        />
        <p className="wg-secondary">Organization profile editing is managed outside the app.</p>
      </Section>
      <Programs orgId={id} {...programs} />
    </>
  );
}
