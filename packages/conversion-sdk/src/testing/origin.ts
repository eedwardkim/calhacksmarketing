import {
  encodeSignedRef, type EventEnvelope, generateClickId, type HmacKeyring, type MintSource, type OriginErrorKey,
  type RegistrySnapshotBody, type SubjectHmacKeyring,
} from '@waggle/contracts';
import { createTrafficClassifierPort } from '@waggle/traffic';
import type { ArrivalDeps } from '../arrival';
import { createArrivalHandler } from '../arrival';
import type { VisitorWarning } from '../carriers';
import type { OriginProgramConfig } from '../config';
import { cookieTarget, openCookie, readCookie } from '../cookie';
import { createLandingMiddleware } from '../landing';
import { createRegistryView, type RegistryView } from '../registry-client';
import type { PendingRefs } from '../slots';
import { keyEntry, keyring, ORG_ID, PLACEMENT_ID, programConfig, randomKey, snapshotBody } from './fixtures';

// An in-memory tenant origin that wires the SDK as its middleware and its /r/ route, and a browser for it.

export const ORIGIN = 'https://origin.example';
export const START = Date.parse('2026-10-01T12:00:00.000Z');
export const DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const { manifest: baseManifest } = programConfig();
export const FULL_MANIFEST: OriginProgramConfig['manifest'] = {
  ...baseManifest,
  supports_arrival_logging: true,
  supports_edge_wrap: true,
  supports_login_state_carry: true,
  supports_multi_touch: true,
  data_provenance_class: 'origin_measured',
};

export function active(ref_code: string, is_nurture = false) {
  return { ref_code, placement_ref_id: PLACEMENT_ID, is_nurture, version: 1 };
}

export function retired(ref_code: string, at: number = START - 1000) {
  return { ref_code, placement_ref_id: PLACEMENT_ID, retired_at: new Date(at).toISOString() };
}

type Snapshot = Partial<Pick<RegistrySnapshotBody, 'active' | 'retired'>>;

export function createOrigin(snapshot: Snapshot = {}, config: Partial<OriginProgramConfig> = {}) {
  const keys = { edge: randomKey(), origin: randomKey() };
  const cookieKeys = keyring(5);
  let now = START;
  let view: RegistryView | null = null;
  const events: EventEnvelope[] = [];
  const refErrors: OriginErrorKey[] = [];
  const warnings: VisitorWarning[] = [];

  const deps = {
    config: programConfig({ manifest: FULL_MANIFEST, ...config }),
    registry: () => view,
    originKeys: keyring(2, keys.origin),
    cookieKeys: cookieKeys as HmacKeyring | undefined,
    subjectKeys: { active_version: 'v1', keys: { v1: keyEntry() } } as SubjectHmacKeyring,
    classifier: createTrafficClassifierPort(),
    landing: { defaultPath: '/apply', allowedPathPrefixes: ['/apply', '/events/'] },
    outbox: { append: async (event: EventEnvelope) => void events.push(event) },
    nodeEnv: 'production' as const,
    hasConsent: () => false,
    now: () => new Date(now),
    onRefError: (key: OriginErrorKey) => void refErrors.push(key),
    onWarning: (warning: VisitorWarning) => void warnings.push(warning),
  } satisfies ArrivalDeps & { subjectKeys: SubjectHmacKeyring };

  function publish(next: Snapshot | null): void {
    const body = next && snapshotBody({ edge_verify_keys: [{ kid: 1, ...keyEntry(keys.edge) }], ...next });
    view = body && createRegistryView({ ...body, signature: 'A'.repeat(86) }, new Date(now));
  }
  publish(snapshot);

  /** Middleware first and the route after it, as in a real app. */
  async function handle(request: Request, overrides: Partial<ArrivalDeps> = {}): Promise<Response> {
    const decision = await createLandingMiddleware({ ...deps, ...overrides })(request);
    if (decision.kind === 'respond') return decision.response;
    const response = new URL(request.url).pathname.startsWith('/r/')
      ? await createArrivalHandler({ ...deps, ...overrides })(request)
      : new Response('page');
    const headers = new Headers(decision.headers);
    response.headers.forEach((value, name) => (name === 'set-cookie' ? headers.append(name, value) : headers.set(name, value)));
    return new Response(response.body, { status: response.status, headers });
  }

  return {
    deps, events, refErrors, warnings, publish, handle,
    advance(ms: number) { now += ms; },
    /** A signed ref, minted `ageS` seconds ago. */
    signed(ref7: string, mintSource: MintSource, { ageS = 0, isNurture = false, key = keys[mintSource] } = {}): string {
      const kid = mintSource === 'edge' ? 1 : 2;
      const tsUnix = Math.floor(now / 1000) - ageS;
      return encodeSignedRef({ orgId: ORG_ID, ref7, mintSource, kid, key, tsUnix, isNurture, clickId: generateClickId() });
    },
    /** The refs inside the cookie that a response sets, or that a Cookie header carries. */
    opened(cookie: string | null): PendingRefs | null {
      const { name } = cookieTarget(deps.config, { nodeEnv: 'production', hostname: 'origin.example' });
      return openCookie(readCookie(cookie, name) ?? '', deps.config, cookieKeys, new Date(now));
    },
  };
}

export type Origin = ReturnType<typeof createOrigin>;

export function headerRecord(headers: Headers): Record<string, string> {
  const record: Record<string, string> = {};
  headers.forEach((value, name) => {
    record[name] = value;
  });
  return record;
}

export interface Visit {
  /** Every URL requested, the last one being the page shown. */
  urls: string[];
  response: Response;
}

export function createBrowser(origin: Pick<Origin, 'handle'>, { cookies = true, headers = {} as Record<string, string> } = {}) {
  const jar = new Map<string, string>();

  function request(target: string, init: RequestInit = {}): Request {
    const all = new Headers({ 'User-Agent': DESKTOP, ...headers });
    new Headers(init.headers).forEach((value, name) => all.set(name, value));
    if (jar.size > 0) all.set('Cookie', [...jar].map(([name, value]) => `${name}=${value}`).join('; '));
    return new Request(new URL(target, ORIGIN), { ...init, headers: all });
  }

  function receive(setCookies: readonly string[]): void {
    if (!cookies) return;
    for (const header of setCookies) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(header) ?? [];
      if (/; Max-Age=0$/.test(header)) jar.delete(name);
      else jar.set(name, value);
    }
  }

  return {
    request, receive,
    cookie: () => request('/').headers.get('Cookie'),
    /** Opens a URL and follows redirects like a browser, which gives up on a loop. */
    async open(target: string, init: RequestInit = {}): Promise<Visit> {
      const urls: string[] = [];
      for (let next = target; ;) {
        const sent = request(next, init);
        urls.push(sent.url);
        const response = await origin.handle(sent);
        receive(response.headers.getSetCookie());
        const location = response.headers.get('Location');
        if (location === null) return { urls, response };
        if (urls.length > 5) throw new Error('redirect loop');
        next = location;
      }
    },
  };
}
