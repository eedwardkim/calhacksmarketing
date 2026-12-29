import { GovernanceError } from './errors';

/** Structurally the TokenCredential of @azure/core-auth, which is not a dependency of its own here. */
export interface TokenSource {
  getToken(scopes: string | string[]): Promise<{ token: string; expiresOnTimestamp: number }>;
}

export interface IdentityEndpoint {
  url: string;
  header: string;
}

const API_VERSION = '2019-08-01';
const TIMEOUT_MS = 10_000;

/**
 * Tokens of the container's system-assigned identity, from the endpoint that Azure Container Apps offers
 * inside the container. The platform sets both variables, so they are no part of the environment of V3 §9.5.
 */
export function createManagedIdentity(endpoint: IdentityEndpoint | null = platformEndpoint()): TokenSource {
  return {
    async getToken(scopes) {
      if (!endpoint) throw new GovernanceError('identity_unavailable');
      const [scope = ''] = Array.isArray(scopes) ? scopes : [scopes];
      const url = new URL(endpoint.url);
      url.searchParams.set('api-version', API_VERSION);
      url.searchParams.set('resource', scope.replace(/\/\.default$/, ''));
      const response = await fetch(url, { headers: { 'X-IDENTITY-HEADER': endpoint.header }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      const body = response.ok ? ((await response.json()) as { access_token?: unknown; expires_on?: unknown }) : {};
      const expiresOn = Number(body.expires_on);
      // The answer itself is a credential, so no part of it goes into an error.
      if (typeof body.access_token !== 'string' || !Number.isFinite(expiresOn)) throw new GovernanceError('identity_unavailable');
      return { token: body.access_token, expiresOnTimestamp: expiresOn * 1000 };
    },
  };
}

function platformEndpoint(): IdentityEndpoint | null {
  const { IDENTITY_ENDPOINT: url, IDENTITY_HEADER: header } = process.env;
  return url && header ? { url, header } : null;
}
