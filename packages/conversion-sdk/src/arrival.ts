import {
  decodeSignedRef,
  DUP_HOP_WINDOW_S,
  encodeNextParam,
  encodeSignedRef,
  type EventEnvelope,
  generateClickId,
  type HmacKeyring,
  type OriginErrorKey,
  type TrafficClassifierPort,
  validateNextParam,
} from '@waggle/contracts';
import { evaluateForStorage, loginStateAllowed, NO_PENDING, pendingCookie, refContext, type VisitorDeps } from './carriers';
import type { OriginProgramConfig } from './config';
import { buildEvent } from './events';
import { activeKey, unixSeconds } from './keys';
import { replaceParameters, safeNext } from './query';
import { type AcceptedRef, canonicalRef, createUnknownRefGuard, evaluateRef, type RefRejectionReason } from './refs';
import { mergePendingRefs, type PendingRefs, type Slot, slotsOf } from './slots';
import { classifyRequest } from './traffic';

// GET /r/<ref>, the direct flow of V3 §3.2. It makes no outbound call: the outbox, the registry snapshot and
// the keys are all local to the origin.

export interface LandingRules {
  /** Used without a usable next=. */
  defaultPath: string;
  /** next= may only lead to these paths and below. Whole segments count: `/apply` does not allow `/applyx`. */
  allowedPathPrefixes: readonly string[];
}

export interface ArrivalDeps extends VisitorDeps {
  landing: LandingRules;
  originKeys: HmacKeyring;
  classifier: TrafficClassifierPort;
  outbox: { append(event: EventEnvelope): Promise<void> };
  /** Refs that this visitor's running login attempt holds. */
  loginState?: (request: Request) => Promise<PendingRefs | null>;
  /**
   * The visitor's address from a header that a trusted proxy sets. It feeds an in-memory rate limit for refs
   * the registry does not know and is never stored. Without it only the limit per host applies.
   */
  clientIp?: (request: Request) => string | null;
  /** Counts for error_counts of daily_totals. */
  onRefError?: (key: OriginErrorKey) => void;
}

const METHODS = ['GET', 'HEAD', 'OPTIONS'];
const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex',
  'Content-Security-Policy': "frame-ancestors 'none'",
};

/** `request.url` must be the public URL of the origin: the redirect stays on its scheme and host. */
export function createArrivalHandler(deps: ArrivalDeps): (request: Request) => Promise<Response> {
  const { config, classifier } = deps;
  if (!isUnambiguousPath(deps.landing.defaultPath) || !validateNextParam(encodeNextParam(deps.landing.defaultPath)).ok) {
    throw new RangeError('landing.defaultPath must be a plain path that starts with "/"');
  }
  const unknownRefs = createUnknownRefGuard({ now: deps.now });
  // The hashes live as long as this process, so nobody else needs the salt.
  const ipSalt = crypto.getRandomValues(new Uint8Array(32));

  async function isWithinRate(request: Request, url: URL, now: Date): Promise<boolean> {
    const ipHash = await classifier.hashDailyIp(deps.clientIp?.(request) ?? null, now.toISOString().slice(0, 10), ipSalt);
    return unknownRefs.allow(url.hostname, ipHash);
  }

  async function loginSlots(request: Request): Promise<Slot[]> {
    if (!deps.loginState || !loginStateAllowed(config)) return [];
    try {
      return slotsOf((await deps.loginState(request)) ?? NO_PENDING);
    } catch {
      deps.onWarning?.('login_state_failed');
      return [];
    }
  }

  return async (request) => {
    if (!config.manifest.supports_arrival_logging) return respond(404);
    if (!METHODS.includes(request.method)) return respond(405, { Allow: METHODS.join(', ') });

    const now = deps.now();
    const url = new URL(request.url);
    const context = refContext(deps, now);
    const traffic = classifyRequest(classifier, request);
    const decision = evaluateRef(refOfPath(url.pathname), context);
    const via = canonicalRef(url.searchParams.get('via') ?? '');
    const redirect = (ref: string | null, setCookie: string | null = null) =>
      respond(302, {
        Location: landingUrl(url, deps.landing, ref === null ? [] : [`ref=${ref}`, ...(via === null ? [] : [`via=${via}`])]),
        ...(setCookie === null ? {} : { 'Set-Cookie': setCookie }),
      });

    // The browser may show a prefetched answer later, so the ref stays in the URL and still binds.
    if (traffic.isPrefetch) return redirect(decision.accepted ? decision.ref : null);
    if (!decision.accepted) {
      deps.onRefError?.(errorKeyOf(decision.reason));
      if (decision.reason === 'snapshot_too_old') deps.onWarning?.('snapshot_too_old');
      return redirect(null);
    }
    const isUnknownBare = decision.clickId === null && decision.registryStatus === 'unverified';
    if (isUnknownBare && !(await isWithinRate(request, url, now))) {
      deps.onRefError?.('rate_limited');
      return redirect(null);
    }

    const click = decision.clickId === null ? mint(decision, deps, now) : decision;
    const cookie = pendingCookie(request, deps, now);
    const known = [...slotsOf(cookie.pending), ...(await loginSlots(request))];
    const carry = carryOf(decision, known, now);
    if (carry !== null) {
      const arrival = {
        ref: click.ref,
        click_id: click.clickId,
        click_origin: 'origin_arrival',
        via,
        carry,
        traffic_class: traffic.trafficClass,
        device_class: traffic.deviceClass,
        ref_integrity: click.integrity,
        registry_status: click.registryStatus,
        is_nurture: click.isNurture,
      } as const;
      try {
        await deps.outbox.append(buildEvent('arrival', arrival, now, 'origin_measured'));
      } catch {
        deps.onRefError?.('outbox_error'); // losing a count is better than losing the visitor
      }
    }

    const slot: Slot = { ref: click.ref, via, arrived_at: now.toISOString(), carried_by: 'url' };
    return redirect(click.ref, cookie.update(mergePendingRefs([slot, ...known], (candidate) => evaluateForStorage(candidate, context))));
  };
}

function refOfPath(pathname: string): string {
  try {
    return decodeURIComponent(/\/r\/([^/]*)\/?$/.exec(pathname)?.[1] ?? '');
  } catch {
    return ''; // malformed percent-encoding is a malformed ref
  }
}

/** A click id of its own turns the bare ref of a printed or shared link into one countable click. */
function mint(bare: AcceptedRef, { config, originKeys, onWarning }: MintDeps, now: Date): AcceptedRef {
  const tsUnix = unixSeconds(now);
  try {
    const { kid, key } = activeKey(originKeys, tsUnix);
    const clickId = generateClickId();
    const ref = encodeSignedRef({
      orgId: config.orgId, ref7: bare.ref7, mintSource: 'origin', kid, key, tsUnix, isNurture: bare.isNurture, clickId,
    });
    return { ...bare, ref, clickId, integrity: 'origin_signed' };
  } catch {
    // Without a usable key the click is still real. It counts as the bare ref it came in as.
    onWarning?.('mint_failed');
    return bare;
  }
}

type MintDeps = Pick<ArrivalDeps, 'originKeys' | 'onWarning'> & { config: Pick<OriginProgramConfig, 'orgId'> };

/**
 * The carry flag of the arrival to record, or null when there is nothing to record (V3 §3.2, §3.4).
 * `known` are the refs this visitor already carries.
 */
function carryOf(incoming: AcceptedRef, known: readonly Slot[], now: Date): boolean | null {
  if (incoming.clickId === null) return false;
  const arrivals = known
    .filter(({ ref }) => clickIdOf(ref) === incoming.clickId)
    .map(({ arrived_at }) => Date.parse(arrived_at));
  if (arrivals.length > 0) return now.getTime() - Math.max(...arrivals) > DUP_HOP_WINDOW_S * 1000 ? true : null;
  // The edge has counted its own click. Core drops the repeat of an origin click by its click id.
  return incoming.integrity === 'signed_click' ? null : false;
}

function clickIdOf(ref: string): string | null {
  const signed = decodeSignedRef(ref);
  return signed.ok ? signed.clickId : null;
}

function errorKeyOf(reason: RefRejectionReason): OriginErrorKey {
  if (reason === 'expired') return 'expired_ref';
  return reason === 'retired' ? 'retired_ref' : 'invalid_ref';
}

/** Always on the origin of the request. Refs inside next= give way to the one that was just clicked. */
function landingUrl(request: URL, { defaultPath, allowedPathPrefixes }: LandingRules, parameters: readonly string[]): string {
  const next = safeNext(request.search);
  const path = next !== null && isAllowedPath(next, allowedPathPrefixes) ? next : defaultPath;
  return replaceParameters(new URL(path, request.origin), ['ref', 'via'], parameters);
}

function isAllowedPath(next: string, prefixes: readonly string[]): boolean {
  if (!isUnambiguousPath(next)) return false;
  const path = pathOf(next);
  return prefixes.some((prefix) => {
    const base = prefix.replace(/\/+$/, '');
    return path === base || path.startsWith(`${base}/`);
  });
}

/**
 * Dot segments climb out of an allowed prefix, and parsers disagree on backslashes and on encoded dots and
 * slashes. No landing page needs any of them.
 */
function isUnambiguousPath(target: string): boolean {
  return !/\\|%(?:2e|2f|5c)|\/\.{1,2}(?:\/|$)/i.test(pathOf(target));
}

function pathOf(target: string): string {
  return target.replace(/[?#].*$/s, '');
}

function respond(status: number, headers: Record<string, string> = {}): Response {
  return new Response(null, { status, headers: { ...SECURITY_HEADERS, ...headers } });
}
