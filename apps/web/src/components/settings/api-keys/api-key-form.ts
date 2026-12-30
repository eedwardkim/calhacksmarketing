import type { ApiKeySettings } from '@waggle/contracts/dtos';
import type { ApiKeyScope } from '@waggle/contracts/enums';
import { createChecks } from '../form/checks';
import { fromUtcInput } from '../form/utc';

export const SCOPE_LABELS: Readonly<Record<ApiKeyScope, string>> = {
  ingest: 'Send events',
  query: 'Read reports',
  mcp: 'Assistant tools (MCP)',
  registry: 'Read the link registry',
};

export interface ApiKeyFields {
  scope: ApiKeyScope;
  program_id: string;
  connector_id: string;
  expires_at: string;
}

export function apiKeyBody(values: ApiKeyFields, now: number) {
  const { need, result } = createChecks();
  const expiresAt = need('expires_at', fromUtcInput(values.expires_at), 'Enter a complete date and time.');
  if (expiresAt && Date.parse(expiresAt) <= now) need('expires_at', undefined, 'Choose a moment in the future.');
  if (values.scope === 'ingest' && values.connector_id === '') need('connector_id', undefined, 'A key that sends events needs a connection.');
  return result({
    scope: values.scope,
    program_id: values.program_id || null,
    connector_id: values.connector_id || null,
    expires_at: expiresAt,
  });
}

export type KeyState = 'active' | 'expired' | 'revoked';

export function keyState({ revoked_at, expires_at }: Pick<ApiKeySettings, 'revoked_at' | 'expires_at'>, now: number): KeyState {
  if (revoked_at !== null) return 'revoked';
  return expires_at !== null && Date.parse(expires_at) <= now ? 'expired' : 'active';
}
