import { listUserOrganizations, type UserOrganization } from '@waggle/auth';
import { loadAccess, type RoleRow } from '@waggle/auth/access';
import { type FrozenConnectorManifest, readStoredManifest } from '@waggle/connector-sdk';
import type { Role } from '@waggle/contracts/enums';
import { AuthGuardError } from '@waggle/contracts/errors';
import { isIncompleteViewEnabled } from '@waggle/contracts/navigation';
import type { AuthGuardPort } from '@waggle/contracts/ports';
import { UuidSchema } from '@waggle/contracts/primitives';
import { type Database, type TenantTx, withTenantTx } from '@waggle/db';
import type { Density } from '@waggle/ui';
import type { Kysely } from 'kysely';
import type { ShellProgram } from '../../../components/shell/app-shell';
import { READ_ROLES } from '../../api/programs/_shared/access';

// Who is asking, for which organization and program. Every page of the app starts here, and nothing of a
// tenant is read before the role check has passed.

export interface AccessDeps {
  db: Kysely<Database>;
  authGuard: AuthGuardPort;
}

export interface PageInput {
  /** Only its cookies matter. */
  request: Request;
  orgId: string | undefined;
  /** Undefined on pages about the whole organization, which then offer the first program in the navigation. */
  programId: string | undefined;
  density: Density;
}

export interface PageProgram extends ShellProgram {
  slug: string;
  timezone: string;
  currency: string;
  privacyMode: 'M0' | 'M1' | 'M2';
  decisionBlindnessEnabled: boolean;
  reviewWindowActive: boolean;
  sealedAt: Date | null;
  manifests: FrozenConnectorManifest[];
}

export interface PageContext {
  userId: string;
  orgId: string;
  /** Null when links can leave the organization out, because the server would pick the same one. */
  orgParam: string | null;
  organization: { id: string; slug: string; name: string; status: 'active' | 'suspended' };
  programs: PageProgram[];
  program: PageProgram | null;
  /** Membership plus the grant on `program`. */
  roles: RoleRow[];
  density: Density;
}

export type PageAccess =
  | { kind: 'signed_out' }
  | { kind: 'choose_organization'; organizations: UserOrganization[] }
  | { kind: 'denied' }
  | { kind: 'ok'; context: PageContext };

export async function resolvePageAccess(deps: AccessDeps, input: PageInput): Promise<PageAccess> {
  let userId: string;
  try {
    ({ userId } = await deps.authGuard.requireSession(input.request));
  } catch (error) {
    if (error instanceof AuthGuardError && error.code === 'unauthorized') return { kind: 'signed_out' };
    throw error;
  }

  const organizations = await listUserOrganizations(deps.db, userId);
  const named = parseUuid(input.orgId);
  const only = organizations.length === 1 ? organizations[0]?.orgId : undefined;
  if (input.orgId !== undefined && !named) return { kind: 'denied' };
  const orgId = named ?? only;
  if (!orgId) return { kind: 'choose_organization', organizations };

  const programId = parseUuid(input.programId);
  if (input.programId !== undefined && !programId) return { kind: 'denied' };
  try {
    // Outside any transaction: the guard takes a connection of its own from the same small pool.
    await deps.authGuard.requireRole({ userId, orgId, programId }, READ_ROLES);
  } catch (error) {
    if (error instanceof AuthGuardError) return { kind: 'denied' };
    throw error;
  }

  const context = await withTenantTx(deps.db, orgId, async (trx): Promise<PageContext | null> => {
    const organization = await trx.selectFrom('organization').select(['id', 'slug', 'name', 'status']).where('id', '=', orgId).executeTakeFirst();
    if (!organization) return null;
    const programs = await loadPrograms(trx, orgId, userId);
    const program = programs.find(({ id }) => id === programId) ?? (programId === undefined ? (programs[0] ?? null) : null);
    if (programId !== undefined && !program) return null;
    const { rows } = await loadAccess(trx, orgId, userId, program?.id);
    return { userId, orgId, orgParam: orgId === only ? null : orgId, organization, programs, program, roles: rows, density: input.density };
  });
  return context ? { kind: 'ok', context } : { kind: 'denied' };
}

export const hasRole = ({ roles }: Pick<PageContext, 'roles'>, allowed: readonly Role[]): boolean => roles.some(({ role }) => allowed.includes(role));

/** The programs this person may read: all of them through a membership, single ones through a grant. */
async function loadPrograms(trx: TenantTx, orgId: string, userId: string): Promise<PageProgram[]> {
  const rows = await trx
    .selectFrom('program as p')
    .select([
      'p.id', 'p.slug', 'p.name', 'p.timezone', 'p.currency', 'p.privacy_mode', 'p.decision_blindness_enabled', 'p.review_window_active',
      'p.sealed_at', 'p.goals_json',
    ])
    .where('p.org_id', '=', orgId)
    .where((eb) =>
      eb.or([
        eb.exists(
          eb.selectFrom('membership as m').select('m.user_id').where('m.org_id', '=', orgId).where('m.user_id', '=', userId).where('m.role', 'in', READ_ROLES),
        ),
        eb.exists(
          eb
            .selectFrom('program_role_grant as g').select('g.user_id')
            .whereRef('g.program_id', '=', 'p.id').where('g.org_id', '=', orgId).where('g.user_id', '=', userId).where('g.role', 'in', READ_ROLES),
        ),
      ]),
    )
    .orderBy('p.name')
    .orderBy('p.id')
    .execute();
  const connections = await trx
    .selectFrom('connection')
    .select(['program_id', 'capability_manifest_json'])
    .where('org_id', '=', orgId)
    .where('status', '=', 'active')
    .execute();

  return rows.map((row) => {
    // The connections that may send events for this program. A malformed manifest reads as "supports nothing".
    const manifests = connections.filter(({ program_id }) => program_id === row.id || program_id === null).map((connection) => readStoredManifest(connection.capability_manifest_json).manifest);
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      timezone: row.timezone,
      currency: row.currency,
      privacyMode: row.privacy_mode,
      decisionBlindnessEnabled: row.decision_blindness_enabled,
      reviewWindowActive: row.review_window_active,
      sealedAt: row.sealed_at,
      manifests,
      incompleteEnabled: isIncompleteViewEnabled(manifests),
      incompleteLabel: navLabelOf(row.goals_json),
    };
  });
}

const DEFAULT_INCOMPLETE_LABEL = 'Incomplete';
const LABEL_MAX = 40;

/** A tenant may call the view something else. The name is configuration, never code. */
export function navLabelOf(config: unknown): string {
  const label = typeof config === 'object' && config !== null && 'incomplete_nav_label' in config ? config.incomplete_nav_label : null;
  return typeof label === 'string' && label.trim() !== '' && label.length <= LABEL_MAX ? label.trim() : DEFAULT_INCOMPLETE_LABEL;
}

const parseUuid = (value: string | undefined): string | undefined => UuidSchema.safeParse(value).data?.toLowerCase();
