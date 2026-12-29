import { generateKeyPairSync } from 'node:crypto';
import type { DeliveryWebhookDefinition } from '@waggle/connector-sdk';
import { sendgridDeliveryWebhook } from '@waggle/connectors-sendgrid';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../../lib/errors';
import { assertConfigAllowed, type ConnectionConfig, mergeConfig } from './config';

const names: Record<string, string[]> = { 'api.example.invalid': ['93.184.216.34'], 'inside.example.invalid': ['93.184.216.34', '10.0.0.8'] };
const resolve = async (hostname: string) => {
  const found = names[hostname];
  if (!found) throw new Error('not found');
  return found;
};
const withCredentials = Object.assign(new URL('https://api.example.invalid/'), { username: 'u', password: 'p' });
async function check(config: ConnectionConfig, deliveryWebhook?: DeliveryWebhookDefinition): Promise<string> {
  try {
    await assertConfigAllowed(deliveryWebhook, config, resolve);
    return 'ok';
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return error.code;
  }
}

describe('assertConfigAllowed', () => {
  it('accepts public https targets, including a name that does not resolve yet', async () => {
    expect(await check({ base_url: 'https://api.example.invalid/v1', nested: { targets: ['https://later.example.invalid/x'] }, page_size: 50 })).toBe('ok');
  });

  it.each([
    'https://127.0.0.1/', 'https://169.254.169.254/latest/meta-data', 'https://[::1]/', 'https://2130706433/', 'https://localhost/',
    'http://api.example.invalid/', withCredentials.href, 'https://api.example.invalid:8443/', 'https://inside.example.invalid/',
    'https://api.example.invalid/?next=https://127.0.0.1/', 'api.example.invalid', '//127.0.0.1/',
  ])('refuses %s', async (url) => {
    expect(await check({ base_url: url })).toBe('url_not_allowed');
    expect(await check({ nested: [{ callback_endpoint: url }] })).toBe('url_not_allowed');
  });

  it('recognizes a URL under any property name', async () => {
    expect(await check({ anything: 'ftp://127.0.0.1/' })).toBe('url_not_allowed');
  });

  it.each(['api_key', 'apikey', 'access_token', 'client_secret', 'password', 'private_key'])('sends %s to the vault instead', async (name) => {
    expect(await check({ [name]: 'x' })).toBe('config_contains_secret');
    expect(await check({ nested: { [name.toUpperCase()]: { deep: 1 } } })).toBe('config_contains_secret');
  });

  it('checks the settings of a delivery webhook', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect(await check({ sendgrid_public_key_pem: pem, allowed_categories: ['spring'] }, sendgridDeliveryWebhook)).toBe('ok');
    const otherCurves = ['secp384r1', 'secp256k1'].map((namedCurve) => generateKeyPairSync('ec', { namedCurve }).publicKey.export({ type: 'spki', format: 'pem' }).toString());
    for (const value of ['nonsense', rsa, ...otherCurves, privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()]) {
      expect(await check({ sendgrid_public_key_pem: value }, sendgridDeliveryWebhook)).toBe('invalid_config');
    }
    expect(await check({ note: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() })).toBe('config_contains_secret');
  });
});

it('mergeConfig replaces, keeps and removes top-level keys', () => {
  expect(mergeConfig({ a: 1, b: { c: 2 }, d: 3 }, { a: 9, b: { e: 1 }, d: null })).toEqual({ a: 9, b: { e: 1 } });
  expect(mergeConfig('damaged', { a: null })).toEqual({});
});
