import { createPublicKey } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { assertSafeOutboundUrl, type HostResolver, OutboundUrlError } from '@waggle/connector-sdk';
import { SENDGRID_CONNECTOR_TYPE } from '@waggle/connectors-sendgrid';
import type { JsonValue } from '@waggle/db';
import { z } from 'zod';
import { ApiError } from '../../../../lib/errors';

// Rules for connection.config_json: readable settings, never credentials, and no URL that points inward.

export const ConfigPatchSchema = z.record(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/), z.json());
export type ConnectionConfig = { [key: string]: JsonValue };

/** Delivery-event webhooks: always tied to one program, and never a source of conversions (V3 §4.4, §5.3). */
const DELIVERY_WEBHOOK_TYPES: ReadonlySet<string> = new Set([SENDGRID_CONNECTOR_TYPE]);
export const isDeliveryWebhook = (connectorType: string): boolean => DELIVERY_WEBHOOK_TYPES.has(connectorType);

const DeliveryWebhookConfigSchema = z.looseObject({
  sendgrid_public_key_pem: z.string().max(2000).refine(isPublicKeyPem).optional(),
  allowed_categories: z.array(z.string().min(1).max(255)).max(100).optional(),
});

function isPublicKeyPem(pem: string): boolean {
  if (!/^\s*-----BEGIN PUBLIC KEY-----/.test(pem)) return false;
  try {
    return createPublicKey(pem).asymmetricKeyType === 'ec';
  } catch {
    return false;
  }
}

/** Merge patch on the top level: null removes a key. Clients never see the stored config, so they cannot resend it. */
export function mergeConfig(current: JsonValue, patch: ConnectionConfig): ConnectionConfig {
  const base = typeof current === 'object' && current !== null && !Array.isArray(current) ? current : {};
  return Object.fromEntries(Object.entries({ ...base, ...patch }).filter(([, value]) => value !== null));
}

const SECRET_KEY = /secret|passw|token|credential|private|api_?key|bearer/;
const URL_KEY = /(?:^|_)(?:url|uri|endpoint|webhook)$/;
const ABSOLUTE_URL = /^\s*[a-z][a-z0-9+.-]*:\/\//i;

export async function assertConfigAllowed(connectorType: string, config: ConnectionConfig, resolve: HostResolver): Promise<void> {
  if (isDeliveryWebhook(connectorType) && !DeliveryWebhookConfigSchema.safeParse(config).success) {
    throw new ApiError(422, 'invalid_config', 'The webhook public key or the category list is not valid.');
  }
  for (const { key, value } of leaves(config)) {
    if (SECRET_KEY.test(key.toLowerCase()) || value?.includes('PRIVATE KEY')) {
      throw new ApiError(422, 'config_contains_secret', 'Credentials do not belong in the configuration. Store them as a connection secret.');
    }
    if (value !== null && (URL_KEY.test(key.toLowerCase()) || ABSOLUTE_URL.test(value))) await assertOutboundTarget(value, resolve);
  }
}

/**
 * An early answer for the person typing the URL. It does not replace the check at connect time: DNS can
 * change afterwards, so the worker resolves again. A name that does not resolve yet is therefore accepted.
 */
async function assertOutboundTarget(value: string, resolve: HostResolver): Promise<void> {
  try {
    await assertSafeOutboundUrl(value, { resolve });
  } catch (error) {
    if (!(error instanceof OutboundUrlError)) throw error;
    if (error.code === 'unresolvable_host') return;
    throw new ApiError(422, 'url_not_allowed', 'Use a public https address without credentials, a custom port or a nested redirect.');
  }
}

/** Every property name in the config (value null), and every string with the name that holds it, at any depth. */
function* leaves(value: JsonValue, key = ''): Generator<{ key: string; value: string | null }> {
  if (typeof value === 'string') yield { key, value };
  else if (Array.isArray(value)) for (const entry of value) yield* leaves(entry, key);
  else if (typeof value === 'object' && value !== null) {
    for (const [name, entry] of Object.entries(value)) {
      yield { key: name, value: null };
      yield* leaves(entry, name);
    }
  }
}

const DNS_TIMEOUT_MS = 2_000;

export const systemResolver: HostResolver = async (hostname) => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('DNS lookup timed out')), DNS_TIMEOUT_MS);
  });
  try {
    return (await Promise.race([lookup(hostname, { all: true }), timeout])).map(({ address }) => address);
  } finally {
    clearTimeout(timer);
  }
};
