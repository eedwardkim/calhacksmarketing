import { Banner } from '@waggle/ui';

/** Shown in place of a request that the API would refuse. `action` completes the sentence "… can". */
export function PermissionRequired({ roles, action }: { roles: string; action: string }) {
  return (
    <Banner>
      <p>Permission required</p>
      <p className="wg-secondary">{roles} can {action}. Ask an owner or admin of the organization for access.</p>
    </Banner>
  );
}

/** For a list that a person may read but not change. */
export function ReadOnlyNote({ roles, action }: { roles: string; action: string }) {
  return <p className="wg-hint">{roles} can {action}. You can read this list.</p>;
}
