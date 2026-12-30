import { randomBytes } from 'node:crypto';
import { createAuthGuardPort, createRateLimitPort } from '@waggle/auth';
import { type AuthHarness, createAuthHarness, syntheticKeyring } from '@waggle/auth/testing/harness';
import { createTestSession } from '@waggle/auth/testing/session';
import { createConnectorRegistry, createDeliveryWebhookRegistry } from '@waggle/connector-sdk';
import { sendgridDeliveryWebhook } from '@waggle/connectors-sendgrid';
import type { VaultPort } from '@waggle/contracts/ports';
import { createSyntheticVaults } from '@waggle/vault/testing';
import type { ApiKeyRouteDeps } from '../../api-keys/handlers';
import type { ConnectionRouteDeps } from '../../connections/handlers';

// Tests only: the real handlers, guard, limiter and vault on a scratch database, without a Next server.

/** Not 1, so a hardcoded key id would show. */
export const WRAP_KID = 4;

export interface RouteHarness extends AuthHarness {
  deps: ConnectionRouteDeps & ApiKeyRouteDeps;
  /** The worker's side of the same wrap key. It can open what the web deps seal. */
  workerVault: VaultPort;
  /** Hostname to addresses; an unknown name does not resolve. */
  dns: Map<string, string[]>;
  cookieFor: (userId: string, signedInSecondsAgo?: number) => Promise<string>;
}

export async function createRouteHarness(templateDatabase: string): Promise<RouteHarness> {
  const base = await createAuthHarness(templateDatabase);
  const vaults = createSyntheticVaults(WRAP_KID);
  const dns = new Map<string, string[]>();
  return {
    ...base,
    dns,
    workerVault: vaults.worker,
    deps: {
      db: base.db,
      authGuard: createAuthGuardPort(base),
      rateLimit: createRateLimitPort(base),
      appOrigin: base.env.BETTER_AUTH_URL,
      connectors: createConnectorRegistry([]),
      deliveryWebhooks: createDeliveryWebhookRegistry([sendgridDeliveryWebhook]),
      vault: vaults.web,
      wrapKeyVersion: WRAP_KID,
      signingKeyring: syntheticKeyring(),
      async resolveHost(hostname) {
        const addresses = dns.get(hostname);
        if (!addresses) throw new Error('not found');
        return addresses;
      },
    },
    cookieFor: (userId, signedInSecondsAgo = 0) => createTestSession(base, userId, new Date(Date.now() - signedInSecondsAgo * 1000)),
  };
}

type Route<Params> = (req: Request, context: { params: Promise<Params> }) => Promise<Response>;

export interface SendOptions<Params> {
  cookie?: string;
  method?: string;
  query?: Record<string, string>;
  body?: unknown;
  params?: Params;
  headers?: Record<string, string>;
}

export async function send<Params>(route: Route<Params>, options: SendOptions<Params> = {}): Promise<{ status: number; body: any; headers: Headers }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const { cookie, body, query = {}, headers = {} } = options;
  const request = new Request(`https://app.example.invalid/api/x?${new URLSearchParams(query)}`, {
    method: options.method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { ...(cookie && { cookie }), ...(body !== undefined && { 'content-type': 'application/json' }), ...headers },
    ...(body !== undefined && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  const response = await route(request, { params: Promise.resolve(options.params ?? ({} as Params)) });
  const text = await response.text();
  return { status: response.status, body: text === '' ? null : JSON.parse(text), headers: response.headers };
}

/** A runtime canary: unique per run, so the secret scanner has nothing to find in the source. */
export const canary = (): string => `canary-${randomBytes(18).toString('base64url')}`;
