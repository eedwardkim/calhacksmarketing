import type { Density } from '@waggle/ui';
import { TabLinks } from '@waggle/ui';
import type { ReactNode } from 'react';
import { appHref, programHref, type Section } from './hrefs';
import { SignOutButton } from './sign-in';

export interface ShellProgram {
  id: string;
  name: string;
  /** Whether a connector of the program reports stage progress. Without one the view does not exist. */
  incompleteEnabled: boolean;
  incompleteLabel: string;
}

interface ShellProps {
  density: Density;
  organizationName: string;
  orgParam: string | null;
  programs: readonly ShellProgram[];
  /** The program the navigation leads to. Null while the organization has none. */
  program: ShellProgram | null;
  active: Section | 'settings';
  title: string;
  children: ReactNode;
}

/** Five items and no more (V3 §7.2). Programs are tabs above the content, not a second navigation. */
export function AppShell({ density, organizationName, orgParam, programs, program, active, title, children }: ShellProps) {
  const sections: { section: Section; label: string }[] = [
    { section: 'links', label: 'Links' },
    ...(program?.incompleteEnabled ? [{ section: 'incomplete' as const, label: program.incompleteLabel }] : []),
    { section: 'overview', label: 'Overview' },
    { section: 'learnings', label: 'Learnings' },
  ];
  return (
    <div className="wg-root app-frame" data-density={density}>
      <a className="app-skip" href="#content">Skip to content</a>
      <header className="app-rail">
        <div className="app-brand">
          <span>Waggle</span>
          <span className="wg-muted wg-break">{organizationName}</span>
        </div>
        <nav aria-label="Main">
          <ul>
            {program
              ? sections.map(({ section, label }) => (
                  <li key={section}>
                    <a href={programHref(program.id, section, orgParam)} aria-current={section === active ? 'page' : undefined}>{label}</a>
                  </li>
                ))
              : null}
            <li>
              <a href={appHref('/settings', orgParam, { program_id: program?.id })} aria-current={active === 'settings' ? 'page' : undefined}>Settings</a>
            </li>
          </ul>
        </nav>
        <SignOutButton />
      </header>
      <main id="content" className="app-main" tabIndex={-1}>
        {active !== 'settings' && programs.length > 1 ? (
          <TabLinks
            label="Programs"
            items={programs.map((item) => ({
              href: programHref(item.id, active === 'incomplete' && !item.incompleteEnabled ? 'links' : active, orgParam),
              label: item.name,
              current: item.id === program?.id,
            }))}
          />
        ) : null}
        <h1 className="app-title">{title}</h1>
        {children}
      </main>
    </div>
  );
}
