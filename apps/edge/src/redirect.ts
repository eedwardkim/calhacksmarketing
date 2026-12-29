import type { EdgeBatchItem } from '@waggle/contracts/ingest';
import type { EdgeBindingKvValue } from '@waggle/contracts/kv';
import type { TrafficClassifierPort } from '@waggle/contracts/ports';
import { v7 as uuidv7 } from 'uuid';
import type { RedirectBindings } from './bindings';
import { isOwnEdgeRef, mintClickRef } from './click-ref';
import { checkDestinationUrl } from './destination-url';
import { loadActiveHost, loadBinding, loadProgramState } from './links';
import { allowedMethods, methodNotAllowed, notFound, redirectTo, unavailable } from './pages';
import { writeShard } from './shards';
import { parseShortPath, parseVia } from './short-path';
import { createUnknownRefLimiter } from './unknown-refs';

export interface RedirectDeps {
  classifier: TrafficClassifierPort;
  now?: () => number;
}

type Traffic = ReturnType<TrafficClassifierPort['classify']>;
type Tenant = Pick<EdgeBatchItem, 'org_id' | 'program_id' | 'placement_ref_id' | 'click_id' | 'is_nurture' | 'ref_integrity' | 'registry_status'>;

const UNKNOWN_TENANT: Tenant = {
  org_id: null, program_id: null, placement_ref_id: null, click_id: null, is_nurture: false, ref_integrity: null, registry_status: 'unverified',
};

/** The wrapped flow of V3 §3.2: short host to landing page in one hop, never through the origin's /r/. */
export function createRedirectHandler({ classifier, now = Date.now }: RedirectDeps) {
  const allowUnknownRef = createUnknownRefLimiter((...input) => classifier.hashDailyIp(...input));

  async function redirect(request: Request, env: RedirectBindings, ctx: Pick<ExecutionContext, 'waitUntil'>): Promise<Response> {
    const url = new URL(request.url);
    const path = parseShortPath(url.pathname);
    if (path.kind === 'none') return notFound(request);
    const host = await loadActiveHost(env.LINKS, url.hostname);
    if (host === null) return notFound(request);

    const nowMs = now();
    const traffic = classify(classifier, request);
    const isLogged = request.method === 'GET' && !traffic.isPrefetch;
    const via = parseVia(url.searchParams.get('via'));
    const event = (refCode: string, tenant: Tenant): EdgeBatchItem => ({
      event_id: uuidv7(),
      host_id: host.host_id,
      ref_code: refCode,
      ...tenant,
      click_origin: 'edge_redirect',
      traffic_class: traffic.trafficClass,
      device_class: traffic.deviceClass,
      via_ref: via,
      carry: false,
      occurred_at: new Date(nowMs).toISOString(),
    });
    /** No tenant is known here, so nothing is minted and the core only counts the hit per host. */
    const unknownRef = (refCode: string): Response => {
      if (isLogged) {
        const rawIp = request.headers.get('CF-Connecting-IP');
        ctx.waitUntil(allowUnknownRef(host.host_id, rawIp, nowMs).then((allowed) => (allowed ? enqueue(env, event(refCode, UNKNOWN_TENANT)) : undefined)));
      }
      return notFound(request);
    };

    if (path.kind === 'broken_ref') return unknownRef(path.text);
    const binding = await loadBinding(env.LINKS, host, path.code);
    if (binding === null) return unknownRef(path.code);
    // Retirement comes before every other question, including whether a signature is valid (V3 §3.4).
    if (binding.status === 'retired') return retired(request, env, binding);

    const program = await loadProgramState(env.LINKS, binding.program_id);
    if (program === null) return unknownRef(path.code);
    if (path.signedRef !== null && !isOwnEdgeRef(env.CLICK_REF_EDGE_KEYS_JSON, path.signedRef, binding.org_id, nowMs)) return unknownRef(path.code);
    if (!hasSafeUrls(binding)) return notFound(request);

    const minted = mintClickRef(env.CLICK_REF_EDGE_KEYS_JSON, { orgId: binding.org_id, ref7: binding.ref_code, isNurture: binding.is_nurture, nowMs });
    if (minted === null) console.error(`[edge] no valid signing key for organization ${binding.org_id}; sending a bare ref`);
    if (isLogged) {
      ctx.waitUntil(enqueue(env, event(binding.ref_code, {
        org_id: binding.org_id,
        program_id: binding.program_id,
        placement_ref_id: binding.placement_ref_id,
        click_id: minted?.clickId ?? null,
        is_nurture: binding.is_nurture,
        ref_integrity: minted ? 'signed_click' : 'registry_bare',
        registry_status: 'verified',
      })));
    }
    return redirectTo(landingUrl(binding.schedule[program.state].destination_url, minted?.ref ?? binding.ref_code, via));
  }

  return async (request: Request, env: RedirectBindings, ctx: Pick<ExecutionContext, 'waitUntil'>): Promise<Response> => {
    if (request.method === 'OPTIONS') return allowedMethods();
    if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed();
    try {
      return await redirect(request, env, ctx);
    } catch (error) {
      console.error(`[edge] redirect failed: ${nameOf(error)}`);
      return unavailable(request);
    }
  };
}

// Neither of these belongs in a classifier, and an address must not leave this worker in any form.
const PRIVATE_HEADERS = ['cookie', 'authorization', 'cf-connecting-ip', 'cf-connecting-ipv6', 'cf-pseudo-ipv4', 'true-client-ip', 'x-real-ip', 'x-forwarded-for', 'forwarded'];

function classify(classifier: TrafficClassifierPort, request: Request): Traffic {
  const headers = new Headers(request.headers);
  for (const name of PRIVATE_HEADERS) headers.delete(name);
  try {
    return classifier.classify({ method: request.method, userAgent: headers.get('User-Agent'), headers: Object.fromEntries(headers) });
  } catch (error) {
    // The visitor still gets to the page, and the click is counted as what it is: unclassified.
    console.error(`[edge] traffic classification failed: ${nameOf(error)}`);
    return { isPrefetch: false, trafficClass: 'unknown', deviceClass: 'unknown' };
  }
}

async function retired(request: Request, env: RedirectBindings, binding: EdgeBindingKvValue): Promise<Response> {
  const fallback = binding.fallback_url ?? (await loadProgramState(env.LINKS, binding.program_id))?.fallback_url ?? null;
  if (fallback === null) return notFound(request);
  const checked = checkDestinationUrl(fallback);
  if (checked.ok) return redirectTo(checked.url);
  console.error(`[edge] refused an unsafe fallback URL (${checked.reason})`);
  return notFound(request);
}

/** The publisher refuses such URLs, so one bad entry means that the whole KV value cannot be trusted. */
function hasSafeUrls({ schedule, fallback_url }: EdgeBindingKvValue): boolean {
  const urls = Object.values(schedule).map((target) => target.destination_url);
  if (fallback_url !== null) urls.push(fallback_url);
  for (const url of urls) {
    const checked = checkDestinationUrl(url);
    if (checked.ok) continue;
    console.error(`[edge] refused an unsafe destination URL (${checked.reason})`);
    return false;
  }
  return true;
}

function landingUrl(destination: string, ref: string, via: string | null): URL {
  const url = new URL(destination);
  url.searchParams.set('ref', ref);
  if (via === null) url.searchParams.delete('via');
  else url.searchParams.set('via', via);
  return url;
}

/** Runs after the response. A click the queue refuses goes to R2, where the core's replay job finds it. */
async function enqueue(env: RedirectBindings, item: EdgeBatchItem): Promise<void> {
  try {
    await env.CLICKS.send(item);
  } catch (error) {
    console.error(`[edge] ALERT the click queue refused an event: ${nameOf(error)}`);
    try {
      await writeShard(env.DLQ_SHARDS, env.R2_DLQ_PREFIX, [item]);
    } catch (shardError) {
      console.error(`[edge] ALERT a click was lost, R2 failed as well: ${nameOf(shardError)}`);
    }
  }
}

/** Messages can quote URLs or header values, so logs carry the class of an error only. */
const nameOf = (error: unknown): string => (error instanceof Error ? error.name : typeof error);
