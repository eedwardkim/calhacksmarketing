import type { ReactNode } from 'react';
import { appHref } from './hrefs';
import { SignInButton } from './sign-in';

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="wg-root app-notice" data-density="comfortable">
      <main>
        <h1 className="app-title">{title}</h1>
        {children}
      </main>
    </div>
  );
}

/** Rendered in place of the page, so the address stays the same and signing in leads straight back to it. */
export function SignInRequired() {
  return (
    <Notice title="Sign in to continue">
      <p className="wg-secondary">This page needs a Waggle account.</p>
      <SignInButton />
    </Notice>
  );
}

/** The same answer for a missing program and one that belongs to somebody else. */
export function NoAccess() {
  return (
    <Notice title="Page not available">
      <p className="wg-secondary">This page does not exist or your role does not include it. Ask an owner or admin of the organization for access.</p>
    </Notice>
  );
}

export function ChooseOrganization({ path, query = {}, organizations }: { path: string; query?: Record<string, string | undefined>; organizations: readonly { orgId: string; orgSlug: string }[] }) {
  if (organizations.length === 0) {
    return (
      <Notice title="No organization yet">
        <p className="wg-secondary">
          Your account is not a member of an organization. If you were given access to a single program, open the link you received for it.
        </p>
      </Notice>
    );
  }
  return (
    <Notice title="Choose an organization">
      <ul className="app-choices">
        {organizations.map(({ orgId, orgSlug }) => <li key={orgId}><a className="wg-button" href={appHref(path, orgId, query)}>{orgSlug}</a></li>)}
      </ul>
    </Notice>
  );
}
