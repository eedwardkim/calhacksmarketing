import type { Density } from '@waggle/ui';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';
import { AppShell } from '@/components/shell/app-shell';
import type { Section } from '@/components/shell/hrefs';
import { ChooseOrganization, NoAccess, SignInRequired } from '@/components/shell/states';
import { DENSITY_COOKIE } from '@/components/shell/density';
import { getContainer, type WebContainer } from '@/lib/container';
import { type PageContext, type PageProgram, resolvePageAccess } from './page-access';

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** The first value: a repeated parameter must not turn into an array further down. */
export function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

interface GuardedPage {
  /** Address of the page, without a query. */
  path: string;
  searchParams: SearchParams;
  programId?: string;
}

type ProgramPageContext = PageContext & { program: PageProgram };

/**
 * Runs `render` only for someone who may see the page. Everybody else gets an explanation in its place
 * with status 200 (never a redirect), so signing in leads back to the same address.
 */
export async function guardPage(page: GuardedPage, render: (context: PageContext, container: WebContainer) => Promise<ReactNode>): Promise<ReactNode> {
  const query = await page.searchParams;
  const rest = Object.fromEntries(Object.entries(query).flatMap(([name, value]) => (name === 'org_id' ? [] : [[name, firstParam(value)]])));
  const container = getContainer();
  const cookie = (await headers()).get('cookie');
  const density: Density = (await cookies()).get(DENSITY_COOKIE)?.value === 'compact' ? 'compact' : 'comfortable';
  const access = await resolvePageAccess(container, {
    request: new Request('http://localhost/', { headers: cookie === null ? {} : { cookie } }),
    orgId: firstParam(query.org_id),
    programId: page.programId,
    density,
  });
  switch (access.kind) {
    case 'signed_out': return <SignInRequired />;
    case 'choose_organization': return <ChooseOrganization path={page.path} query={rest} organizations={access.organizations} />;
    case 'denied': return <NoAccess />;
    case 'ok': return render(access.context, container);
  }
}

export function guardProgramPage(
  section: Section,
  programId: string,
  searchParams: SearchParams,
  render: (context: ProgramPageContext, container: WebContainer) => Promise<ReactNode>,
): Promise<ReactNode> {
  return guardPage({ path: `/programs/${encodeURIComponent(programId)}/${section}`, searchParams, programId }, async (context, container) =>
    context.program ? render({ ...context, program: context.program }, container) : <NoAccess />,
  );
}

export function Shell({ context, active, title, children }: { context: PageContext; active: Section | 'settings'; title: string; children: ReactNode }) {
  // Only what the frame shows: manifests and modes stay on the server.
  const shown = ({ id, name, incompleteEnabled, incompleteLabel }: PageProgram) => ({ id, name, incompleteEnabled, incompleteLabel });
  return (
    <AppShell
      density={context.density}
      organizationName={context.organization.name}
      orgParam={context.orgParam}
      programs={context.programs.map(shown)}
      program={context.program && shown(context.program)}
      active={active}
      title={title}
    >
      {children}
    </AppShell>
  );
}
