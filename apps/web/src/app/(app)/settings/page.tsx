import { UuidSchema } from '@waggle/contracts/primitives';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { SettingsView } from '@/components/settings/settings-view';
import { settingsTab } from '@/components/settings/tabs';
import type { PageProgram } from '../_lib/page-access';
import { firstParam, guardPage, type SearchParams, Shell } from '../_lib/page';
import { loadSettingsPermissions } from './access';
import { listConnectorTypes } from './connector-types';
import '@/styles/settings.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Settings' };

export default async function SettingsPage({ searchParams }: { searchParams: SearchParams }): Promise<ReactNode> {
  const query = await searchParams;
  const programId = UuidSchema.safeParse(firstParam(query.program_id)).data;
  return guardPage({ path: '/settings', searchParams, programId }, async (context, { db, connectors, deliveryWebhooks }) => (
    <Shell context={context} active="settings" title="Settings">
      <SettingsView
        tab={settingsTab(firstParam(query.tab))}
        orgParam={context.orgParam}
        userId={context.userId}
        organization={context.organization}
        programs={context.programs.map(shown)}
        program={context.program && shown(context.program)}
        permissions={await loadSettingsPermissions(db, context)}
        connectorTypes={listConnectorTypes(connectors, deliveryWebhooks)}
        density={context.density}
      />
    </Shell>
  ));
}

// The rest of a program stays on the server until a tab asks the API for it.
const shown = ({ id, name, currency }: PageProgram) => ({ id, name, currency });
