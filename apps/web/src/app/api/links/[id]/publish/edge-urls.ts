import { PROGRAM_STATES, ProgramStateSchema } from '@waggle/contracts/enums';
import type { EdgeBindingKvValue } from '@waggle/contracts/kv';
import { checkDestinationUrl } from '@waggle/edge-client';
import { z } from 'zod';
import { IdSchema } from '../../../programs/_shared/fields';
import { unprocessable } from '../../../programs/_shared/http';
import { destinationUnavailable, type DestinationRow, isAllowedPath, resolveUrl } from '../../schedule';

// Which URLs may leave for the edge (V3 §3.5, §8 #5). Rows can be older than today's rules, or written
// past the API, so nothing that was checked when a link was saved is taken for granted here.

export interface EdgeDestination extends DestinationRow {
  arrival_url_pattern: string | null;
}

const StoredScheduleSchema = z.record(ProgramStateSchema, z.strictObject({ destination_id: IdSchema, path_override: z.string().nullable() }));

const pathNotAllowed = () => unprocessable('path_not_allowed', 'This path is not allowed for the destination.');

/** Turns the stored schedule of a binding into the one the edge reads. `destinations` are the active ones of the organization. */
export function resolveSchedule(stored: unknown, destinations: readonly EdgeDestination[]): EdgeBindingKvValue['schedule'] {
  const schedule = StoredScheduleSchema.safeParse(stored).data;
  if (!schedule) throw unprocessable('schedule_incomplete', 'The schedule of this short link is not complete. Save it again.');
  const entries = PROGRAM_STATES.map((state) => {
    const { destination_id, path_override } = schedule[state];
    const destination = destinations.find(({ id }) => id === destination_id);
    if (!destination) throw destinationUnavailable();
    return [state, { destination_url: resolveTarget(destination, path_override, destinations) }] as const;
  });
  return Object.fromEntries(entries) as EdgeBindingKvValue['schedule'];
}

/** A fallback comes from the request, so it needs an active destination that would allow it as a target. */
export function assertFallbackAllowed(fallback: string, destinations: readonly EdgeDestination[]): void {
  const url = strictUrl(fallback);
  const isApproved = destinations.some(
    (destination) =>
      originOf(destination.base_url) === url.origin &&
      (isAllowedPath(destination, `${url.pathname}${url.search}`) || landingHref(destination) === url.href),
  );
  if (!isApproved) throw pathNotAllowed();
  assertNoArrivalPath(url, destinations);
}

/** Null when resolveUrl() refuses it: another destination's mistake does not block a fallback. */
function landingHref(destination: EdgeDestination): string | null {
  try {
    return new URL(resolveUrl(destination, null)).href;
  } catch {
    return null;
  }
}

function resolveTarget(destination: EdgeDestination, path: string | null, destinations: readonly EdgeDestination[]): string {
  const { origin } = strictUrl(destination.base_url);
  if (path === null) {
    assertLandingPage(destination, origin);
  } else {
    const raw = `${origin}${path}`; // the text as stored, before the parser has rewritten any of it
    const checked = checkDestinationUrl(raw);
    // isAllowedPath() refuses a next parameter as well, but that is an unsafe address and not a wrong prefix.
    const forwards = !checked.ok && checked.reason === 'nested_next';
    if (!forwards && !isAllowedPath(destination, path)) throw pathNotAllowed();
    strictUrl(raw);
  }
  if (destination.arrival_url_pattern !== null && arrivalFolder(destination) === null) throw pathNotAllowed();
  const resolved = resolveUrl(destination, path);
  assertNoArrivalPath(strictUrl(resolved), destinations);
  return resolved;
}

function assertLandingPage(destination: EdgeDestination, origin: string): void {
  // resolveUrl() silently replaces a broken landing page by base_url. Here it is refused.
  const pattern = destination.landing_url_pattern;
  if (pattern !== null && !pattern.includes('{') && strictUrl(pattern).origin !== origin) throw pathNotAllowed();
  const { pathname, search } = new URL(resolveUrl(destination, null));
  if (destination.allowed_path_prefixes.length > 0 && !isAllowedPath(destination, `${pathname}${search}`)) throw pathNotAllowed();
}

function strictUrl(raw: string): URL {
  const checked = checkDestinationUrl(raw);
  if (!checked.ok) throw unprocessable('unsafe_destination_url', 'The destination is not a safe HTTPS address.');
  return checked.url;
}

// --- Arrival paths

/** A wrapped link that led to an arrival route such as /r/{ref} would hop twice and be counted twice (V3 §3.2). */
function assertNoArrivalPath(url: URL, destinations: readonly EdgeDestination[]): void {
  const decoded = decodeOnce(url.pathname);
  for (const destination of destinations) {
    if (originOf(destination.base_url) !== url.origin) continue;
    const folder = arrivalFolder(destination);
    // A pattern right under the root would rule out every page of the origin.
    if (!folder) continue;
    if (decoded === null || isInside(url.pathname, folder) || isInside(decoded, folder)) throw pathNotAllowed();
  }
}

/** "/r" for https://origin.example.invalid/r/{ref}. Null without a usable pattern on the destination's own origin. */
function arrivalFolder({ arrival_url_pattern, base_url }: EdgeDestination): string | null {
  const [beforeRef = ''] = arrival_url_pattern?.split('{') ?? [];
  const origin = originOf(beforeRef);
  return origin !== null && origin === originOf(base_url) ? new URL(beforeRef).pathname.replace(/\/+$/, '') : null;
}

const isInside = (pathname: string, folder: string): boolean => pathname === folder || pathname.startsWith(`${folder}/`);

const originOf = (text: string): string | null => (URL.canParse(text) ? new URL(text).origin : null);

function decodeOnce(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}
