import { randomUUID } from 'node:crypto';
import {
  type ApiErrorDto, encodeNextParam, type OriginErrorKey, StateActionSchema, validateNextParam,
} from '@waggle/contracts';
import {
  type BindingResult, bindPendingRefs, capturePendingRefs, clearOnSignOut, createArrivalHandler, createEventBuilders,
  createIncompleteHandlers, createLandingMiddleware, inlineRefOf, LANDING_MATCHER, needsBinding, type OriginProgramConfig,
  parseLoginState, readCookie, type RegistryView, type VisitorWarning,
} from '@waggle/conversion-sdk';
import { classifyRequest } from '@waggle/conversion-sdk/traffic';
import { createTrafficClassifierPort } from '@waggle/traffic';
import { z } from 'zod';
import { createIncompleteSource } from './incomplete';
import type { SimulatorKeys } from './keys';
import type { MemoryOutbox, OutboxTx } from './outbox';
import type { People } from './people';
import type { SimulatedStage, SimulatedTenant } from './tenant';

// A small conversion origin around the SDK. Every difference between tenants comes from the capability
// manifest and the stage flags, never from who the tenant is (V3 §2.4).

export interface OriginAppDeps {
  tenant: SimulatedTenant;
  config: OriginProgramConfig;
  keys: SimulatorKeys;
  registry: () => RegistryView | null;
  outbox: MemoryOutbox;
  people: People;
  isReviewWindowActive: () => boolean;
  now: () => Date;
  onRefError: (key: OriginErrorKey) => void;
  onWarning: (warning: VisitorWarning) => void;
}

/** Set it to `granted` to consent to the attribution cookie. It stands in for the banner of a real origin. */
export const CONSENT_COOKIE = 'consent';
const SESSION_COOKIE = 'session';

const OriginUserIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const StageBodySchema = z.strictObject({
  state_action: StateActionSchema.default('entered'),
  instance_key: z.string().min(1).optional(),
});
const ProgressBodySchema = z.strictObject({
  completed_section_keys: z.array(z.string()),
  current_section_key: z.string().nullable().default(null),
});

interface LoginAttempt {
  originUserId: string;
  /** Serialized, as in the database column of a real origin. */
  loginState: string;
  next: string;
}

export function createOriginApp(deps: OriginAppDeps): (request: Request) => Promise<Response> {
  const { tenant, config, keys, outbox, people, now } = deps;
  const { landing } = tenant;
  const sessions = new Map<string, string>();
  const loginAttempts = new Map<string, LoginAttempt>();
  const classifier = createTrafficClassifierPort();

  const sdk = {
    config,
    registry: deps.registry,
    originKeys: keys.origin,
    cookieKeys: keys.cookie,
    subjectKeys: keys.subject,
    nodeEnv: 'development' as const,
    hasConsent: ({ headers }: Pick<Request, 'headers'>) => readCookie(headers.get('Cookie'), CONSENT_COOKIE) === 'granted',
    isOptedOut: (request: Pick<Request, 'headers'>) => hasOptedOut(userOf(request)),
    now,
    onWarning: deps.onWarning,
  };
  const landingMiddleware = createLandingMiddleware({ ...sdk, classifier });
  const handleArrival = createArrivalHandler({
    ...sdk,
    landing,
    classifier,
    outbox: { append: (event) => outbox.transaction(async (tx) => tx.append(event)) },
    onRefError: deps.onRefError,
  });
  const incompleteHandlers = createIncompleteHandlers({
    config,
    serviceToken: keys.incompleteServiceToken,
    assertionPublicKeyB64: keys.assertion.publicKeyB64,
    expectedKid: keys.assertion.kid,
    isReviewWindowActive: async () => deps.isReviewWindowActive(),
    ...createIncompleteSource({ config, subjectKeys: keys.subject, stages: tenant.stages, people, outbox, now }),
    now,
  });
  const events = createEventBuilders(sdk);

  function userOf({ headers }: Pick<Request, 'headers'>): string | null {
    return sessions.get(readCookie(headers.get('Cookie'), SESSION_COOKIE) ?? '') ?? null;
  }

  function hasOptedOut(originUserId: string | null): boolean {
    return originUserId !== null && (people.find(originUserId)?.optedOut ?? false);
  }

  function bind(tx: OutboxTx, request: Pick<Request, 'url' | 'headers'>, originUserId: string, loginState: string | null): Promise<BindingResult> {
    return bindPendingRefs(
      tx,
      {
        originUserId,
        request,
        loginState: loginState === null ? null : parseLoginState(JSON.parse(loginState)),
        optedOut: hasOptedOut(originUserId),
        occurredAt: now(),
      },
      { ...sdk, outbox: { append: async (transaction: OutboxTx, event) => transaction.append(event) } },
    );
  }

  // --- Pages

  async function showLanding(request: Request, url: URL): Promise<Response> {
    const originUserId = userOf(request);
    if (originUserId === null) {
      // Refs in the URL travel on inside next=, so a browser without cookies still binds them (V3 §3.3).
      return page('Landing', `<a href="/login${nextQuery(`${url.pathname}${url.search}`)}">Sign in</a>`);
    }
    if (classifyRequest(classifier, request).isPrefetch || !needsBinding(request, sdk)) return page('Signed in');
    const bound = await outbox.transaction((tx) => bind(tx, request, originUserId, null));
    return bound.redirectTo === null ? page('Signed in', '', bound.setCookies) : redirect(bound.redirectTo, bound.setCookies);
  }

  // --- Sign-in by an emailed link. The link is shown instead of mailed, and may be opened in any browser.

  async function startLogin(request: Request, url: URL): Promise<Response> {
    const form = await request.formData().catch(() => null);
    const originUserId = OriginUserIdSchema.safeParse(form?.get('user'));
    if (!originUserId.success) return refuse(400, 'invalid_request');
    const next = url.searchParams.get('next');
    const attemptId = randomUUID();
    loginAttempts.set(attemptId, {
      originUserId: originUserId.data,
      loginState: JSON.stringify(capturePendingRefs({ request }, sdk)),
      next: next !== null && isLandingPath(next.replace(/[?#].*$/s, '')) ? next : landing.defaultPath,
    });
    return page('Check your mail', `<a href="/login/complete?attempt=${attemptId}">Finish signing in</a>`);
  }

  async function finishLogin(request: Request, url: URL): Promise<Response> {
    // Mail scanners and link previews open links too, and this one works only once.
    if (classifyRequest(classifier, request).isPrefetch) return new Response(null, { status: 204 });
    const attemptId = url.searchParams.get('attempt') ?? '';
    const attempt = loginAttempts.get(attemptId);
    if (!attempt) return refuse(400, 'unknown_login_attempt');

    const { originUserId } = attempt;
    const sessionId = randomUUID();
    // Bound as a request for the page that comes next, whose URL may still carry the ref. Otherwise opening
    // that page would bind the same click a second time.
    const nextPage = { url: new URL(attempt.next, url.origin).href, headers: request.headers };
    const bound = await outbox.transaction(async (tx) => {
      tx.onCommit(() => {
        loginAttempts.delete(attemptId);
        sessions.set(sessionId, originUserId);
        people.signIn(originUserId, now());
      });
      return bind(tx, nextPage, originUserId, attempt.loginState);
    });
    return redirect(bound.redirectTo ?? nextPage.url, [...bound.setCookies, sessionCookie(sessionId)]);
  }

  async function logout(request: Request, url: URL): Promise<Response> {
    sessions.delete(readCookie(request.headers.get('Cookie'), SESSION_COOKIE) ?? '');
    return redirect(new URL(landing.defaultPath, url.origin).href, [clearOnSignOut(request, sdk), `${sessionCookie('')}; Max-Age=0`]);
  }

  // --- Conversions

  async function enterStage(request: Request, stage: SimulatedStage): Promise<Response> {
    const originUserId = userOf(request);
    if (originUserId === null) return refuse(401, 'unauthorized');
    const body = StageBodySchema.safeParse(await readJson(request));
    if (!body.success) return refuse(400, 'invalid_request');
    const { state_action, instance_key } = body.data;
    if (stage.isRepeatable !== (instance_key !== undefined)) {
      return refuse(400, stage.isRepeatable ? 'missing_instance_key' : 'unexpected_instance_key');
    }

    return outbox.transaction(async (tx) => {
      const bound = needsBinding(request, sdk) ? await bind(tx, request, originUserId, null) : null;
      // Without touch.bound, the conversion is the only event that can name its source (V3 §2.4 #5).
      const inline_ref = bound && !config.manifest.supports_multi_touch ? inlineRefOf(bound.pending) : null;
      const occurredAt = now();
      const instance = instance_key === undefined ? {} : { instance_key };
      tx.append(events.stageEntered({ originUserId, occurredAt, payload: { stage_key: stage.key, state_action, ...instance, inline_ref } }));
      tx.onCommit(() => people.recordActivity(originUserId, stage, [], occurredAt));
      return created([...(bound?.setCookies ?? []), ...(inline_ref ? [clearOnSignOut(request, sdk)] : [])]);
    });
  }

  async function reportProgress(request: Request, stage: SimulatedStage): Promise<Response> {
    const originUserId = userOf(request);
    if (originUserId === null) return refuse(401, 'unauthorized');
    const body = ProgressBodySchema.safeParse(await readJson(request));
    if (!body.success) return refuse(400, 'invalid_request');
    const { completed_section_keys, current_section_key } = body.data;
    const known = new Set(stage.sections.map(({ key }) => key));
    const named = [...completed_section_keys, ...(current_section_key === null ? [] : [current_section_key])];
    if (named.some((key) => !known.has(key))) return refuse(400, 'unknown_section');

    const occurredAt = now();
    const payload = { stage_key: stage.key, completed_section_keys, current_section_key, last_active_at: occurredAt.toISOString() };
    await outbox.transaction(async (tx) => {
      tx.append(events.stageProgress({ originUserId, occurredAt, payload }));
      tx.onCommit(() => people.recordActivity(originUserId, stage, completed_section_keys, occurredAt));
    });
    return created([]);
  }

  // --- Routing

  function isLandingPath(pathname: string): boolean {
    return landing.allowedPathPrefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  }

  async function route(request: Request, url: URL): Promise<Response> {
    const { pathname } = url;
    if (pathname.startsWith('/r/')) return handleArrival(request);
    if (pathname === '/incomplete') return incompleteHandlers.incomplete(request);
    if (pathname === '/incomplete/reminders') return incompleteHandlers.reminders(request);

    const isRead = request.method === 'GET' || request.method === 'HEAD';
    const isPost = request.method === 'POST';
    if (isRead && isLandingPath(pathname)) return showLanding(request, url);
    if (isRead && pathname === '/login') return page('Sign in', '<form method="post"><input name="user"><button>Send link</button></form>');
    if (isPost && pathname === '/login') return startLogin(request, url);
    if (isRead && pathname === '/login/complete') return finishLogin(request, url);
    if (isPost && pathname === '/logout') return logout(request, url);

    const [, stageKey, suffix] = /^\/stages\/([^/]+)(\/progress)?$/.exec(pathname) ?? [];
    const stage = tenant.stages.find(({ key }) => key === stageKey);
    if (!isPost || !stage) return refuse(404, 'not_found');
    if (suffix === undefined) return enterStage(request, stage);
    return config.manifest.supports_stage_progress && stage.sections.length > 0 ? reportProgress(request, stage) : refuse(404, 'not_found');
  }

  const isMatched = new RegExp(`^${LANDING_MATCHER}$`);

  /** Middleware first and the route after it, as in a Next.js app. */
  return async (request) => {
    const url = new URL(request.url);
    if (!isMatched.test(url.pathname)) return route(request, url);
    const decision = await landingMiddleware(request);
    return decision.kind === 'respond' ? decision.response : withHeaders(await route(request, url), decision.headers);
  };
}

function withHeaders(response: Response, fromMiddleware: Headers): Response {
  const headers = new Headers(fromMiddleware);
  response.headers.forEach((value, name) => {
    if (name === 'set-cookie') headers.append(name, value); // later ones win, so those of the route come last
    else headers.set(name, value);
  });
  return new Response(response.body, { status: response.status, headers });
}

function nextQuery(path: string): string {
  const encoded = encodeNextParam(path);
  return validateNextParam(encoded).ok ? `?next=${encoded}` : '';
}

/** `Secure` is missing because the simulator speaks plain HTTP. */
function sessionCookie(sessionId: string): string {
  return `${SESSION_COOKIE}=${sessionId}; Path=/; HttpOnly; SameSite=Lax`;
}

/** An empty body counts as `{}`. */
async function readJson(request: Request): Promise<unknown> {
  try {
    return JSON.parse((await request.text()) || '{}');
  } catch {
    return undefined;
  }
}

function page(title: string, content = '', setCookies: readonly string[] = []): Response {
  const headers = withCookies({ 'Content-Type': 'text/html; charset=utf-8' }, setCookies);
  return new Response(`<!doctype html><title>${title}</title><h1>${title}</h1>${content}`, { headers });
}

function redirect(location: string, setCookies: readonly string[]): Response {
  return new Response(null, { status: 303, headers: withCookies({ Location: location, 'Cache-Control': 'no-store' }, setCookies) });
}

function created(setCookies: readonly string[]): Response {
  return new Response(null, { status: 201, headers: withCookies({}, setCookies) });
}

function refuse(status: number, code: string): Response {
  const body: ApiErrorDto = { error: { code, message: 'The request was refused.', request_id: null } };
  return Response.json(body, { status });
}

function withCookies(init: Record<string, string>, setCookies: readonly string[]): Headers {
  const headers = new Headers(init);
  for (const cookie of setCookies) headers.append('Set-Cookie', cookie);
  return headers;
}
