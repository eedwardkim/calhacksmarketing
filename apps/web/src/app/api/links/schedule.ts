import { hasNextParam } from '@waggle/connector-sdk';
import { PROGRAM_STATES, type ProgramState, ProgramStateSchema } from '@waggle/contracts/enums';
import { hasControlChar, HttpsUrlSchema } from '@waggle/contracts/primitives';
import { z } from 'zod';
import { IdSchema } from '../programs/_shared/fields';
import { unprocessable } from '../programs/_shared/http';

/** What the client sends: any subset of states. */
export const ScheduleInputSchema = z.partialRecord(
  ProgramStateSchema,
  z.strictObject({ destination_id: IdSchema, path_override: z.string().max(1024).nullable().optional() }),
);
export type ScheduleInput = z.infer<typeof ScheduleInputSchema>;

/** What short_binding.schedule_json stores (V3 §5.3). The edge form with resolved URLs is built on publish. */
export type Schedule = Record<ProgramState, { destination_id: string; path_override: string | null }>;

export interface DestinationRow {
  id: string;
  base_url: string;
  allowed_path_prefixes: string[];
  landing_url_pattern: string | null;
  arrival_url_pattern?: string | null;
}

/**
 * Checks every target and fills in the states that were left out with the link's own destination. The
 * edge contract requires all five states, so an incomplete schedule could be saved but never published.
 */
export function completeSchedule(input: ScheduleInput, ownDestinationId: string, destinations: ReadonlyMap<string, DestinationRow>): Schedule {
  if (Object.keys(input).length === 0) throw unprocessable('schedule_required', 'A short link needs a schedule with at least one state.');
  const entries = PROGRAM_STATES.map((state) => {
    const target = input[state] ?? { destination_id: ownDestinationId };
    const destination = destinations.get(target.destination_id);
    if (!destination) throw destinationUnavailable();
    return [state, { destination_id: destination.id, path_override: storedPath(destination, target.path_override ?? null) }] as const;
  });
  return Object.fromEntries(entries) as Schedule;
}

const pathNotAllowed = () => unprocessable('path_not_allowed', 'This path is not allowed for the destination.');

export const destinationUnavailable = () => unprocessable('destination_unavailable', 'This destination does not exist or is retired.');

/** Null only for a destination without allowed prefixes, where no path but its own landing page exists. */
function storedPath(destination: DestinationRow, path: string | null): string | null {
  if (path !== null) {
    if (!isAllowedPath(destination, path)) throw pathNotAllowed();
    return path;
  }
  const landing = new URL(landingUrl(destination)); // also refuses an unsafe landing page that no prefix check would see
  if (destination.allowed_path_prefixes.length === 0) return null;
  const landingPath = `${landing.pathname}${landing.search}`;
  if (landing.origin !== new URL(destination.base_url).origin || !isAllowedPath(destination, landingPath)) {
    throw unprocessable('path_required', 'Choose a path: this destination has no landing page of its own.');
  }
  return landingPath;
}

export function isAllowedPath(destination: DestinationRow, path: string): boolean {
  if (!path.startsWith('/') || path.includes('\\') || path.includes('#') || hasControlChar(path)) return false;
  const base = new URL(destination.base_url);
  if (!URL.canParse(path, base)) return false;
  const url = new URL(path, base);
  // The parser resolves "..", "%2e%2e" and "//host". A path that it changes is not the path that was approved.
  if (url.origin !== base.origin || `${url.pathname}${url.search}` !== path) return false;
  // It leaves encoded slashes alone, though a server that decodes them first would see "/apply/..%2fadmin" as "/admin".
  if (/%(?:2f|5c)/i.test(url.pathname) || hasNextParam(url.searchParams) || isArrivalPath(destination, url)) return false;
  return destination.allowed_path_prefixes.some((prefix) => {
    const folder = prefix.replace(/\/+$/, '');
    return url.pathname === folder || url.pathname.startsWith(`${folder}/`);
  });
}

/**
 * Whether the URL lies under the arrival route of the destination, such as /r/{ref}. A wrapped link has been
 * counted at the edge already, so leading it through there would hop twice and count twice (V3 §3.2).
 */
export function isArrivalPath(destination: DestinationRow, url: URL): boolean {
  const prefix = destination.arrival_url_pattern?.split('{')[0];
  if (!prefix || !URL.canParse(prefix) || new URL(prefix).origin !== new URL(destination.base_url).origin) return false;
  const folder = new URL(prefix).pathname.replace(/\/+$/, '');
  if (folder === '') return false; // a pattern right under the root would rule out every page of the origin
  try {
    return [url.pathname, decodeURIComponent(url.pathname)].some((path) => path === folder || path.startsWith(`${folder}/`));
  } catch {
    return true; // not decodable, so nobody can say where it leads
  }
}

/** A pattern with a placeholder is not a page that anyone can land on. */
function landingUrl(destination: DestinationRow): string {
  const pattern = destination.landing_url_pattern;
  const usable = pattern !== null && !pattern.includes('{') && HttpsUrlSchema.safeParse(pattern).success;
  return finalPage(destination, usable ? pattern : destination.base_url);
}

/** Throws path_not_allowed for a URL that leads on to another page, which can be in rows older than the check on input. */
export function resolveUrl(destination: DestinationRow, path: string | null): string {
  return path === null ? landingUrl(destination) : finalPage(destination, new URL(path, destination.base_url).toString());
}

/** An approved page must not be able to send the visitor on to another one (V3 §3.2, §8 #5). */
function finalPage(destination: DestinationRow, url: string): string {
  const parsed = new URL(url);
  if (hasNextParam(parsed.searchParams) || isArrivalPath(destination, parsed)) throw pathNotAllowed();
  return url;
}
