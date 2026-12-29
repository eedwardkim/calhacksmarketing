import { API_KEY_SCOPES, ApiKeyScopeSchema, SIGNING_SECRET_ENC_BYTES } from '@waggle/contracts';
import { createHash, randomBytes } from 'node:crypto';
import { v7 as uuidv7 } from 'uuid';
import { describe, expect, it } from 'vitest';
import { hashApiKeyToken, mintApiKeyToken, openSigningSecret, sealSigningSecret, SigningSecretError } from './api-key';
import { syntheticKeyring } from './testing/harness';

describe('mintApiKeyToken', () => {
  it.each([['ingest', 'in'], ['query', 'qy'], ['mcp', 'mc'], ['registry', 'rg']] as const)('formats %s keys with the scope code %s', (scope, scopeCode) => {
    const { token, keyPrefix, keyHash, lastFour } = mintApiKeyToken(scope);
    expect(token).toMatch(new RegExp(`^wgk_${scopeCode}_${keyPrefix}_[0-9A-Za-z]{32}$`));
    expect(keyPrefix).toMatch(/^[0-9a-z]{8}$/);
    expect(keyHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(hashApiKeyToken(token)).toBe(keyHash);
    expect(token.endsWith(lastFour)).toBe(true);
  });

  it('has no edge_ingest scope', () => {
    expect(API_KEY_SCOPES).toEqual(['ingest', 'query', 'mcp', 'registry']);
    expect(ApiKeyScopeSchema.safeParse('edge_ingest').success).toBe(false);
  });

  it('draws from all of base62 and does not repeat', () => {
    const tokens = Array.from({ length: 400 }, () => mintApiKeyToken('query').token);
    expect(new Set(tokens).size).toBe(tokens.length);
    // 12,800 characters: missing any one of 62 has a probability below 1e-88.
    expect(new Set(tokens.flatMap((token) => [...token.slice(-32)])).size).toBe(62);
  });
});

describe('signing secret encryption', () => {
  const keyring = syntheticKeyring(7);
  const binding = { orgId: uuidv7(), apiKeyId: uuidv7(), keyPrefix: 'ab12cd34' };
  const secret = randomBytes(32);

  it('stores version, kid, nonce, ciphertext and tag in exactly 62 bytes', () => {
    const sealed = sealSigningSecret(keyring, binding, secret);
    expect(sealed).toHaveLength(SIGNING_SECRET_ENC_BYTES);
    expect([sealed[0], sealed[1]]).toEqual([0x01, 7]);
    expect(Buffer.from(openSigningSecret(keyring, binding, sealed)).equals(secret)).toBe(true);
    expect(Buffer.from(sealSigningSecret(keyring, binding, secret)).equals(sealed)).toBe(false);
  });

  it('opens only for its own organization, key and prefix', () => {
    const sealed = sealSigningSecret(keyring, binding, secret);
    for (const other of [{ orgId: uuidv7() }, { apiKeyId: uuidv7() }, { keyPrefix: 'ab12cd35' }]) {
      expect(() => openSigningSecret(keyring, { ...binding, ...other }, sealed)).toThrow(SigningSecretError);
    }
    expect(openSigningSecret(keyring, { ...binding, orgId: binding.orgId.toUpperCase() }, sealed)).toHaveLength(32);
  });

  it('rejects a change to any byte', () => {
    const sealed = sealSigningSecret(keyring, binding, secret);
    for (let i = 0; i < sealed.length; i += 1) {
      const tampered = Uint8Array.from(sealed);
      tampered[i] = (tampered[i] as number) ^ 1;
      expect(() => openSigningSecret(keyring, binding, tampered)).toThrow(SigningSecretError);
    }
  });

  it('respects the validity window of the keyring entry', () => {
    const sealed = sealSigningSecret(keyring, binding, secret);
    const entry = keyring.keys['7'] as (typeof keyring.keys)[string];
    const ring = (change: Partial<typeof entry>) => ({ active_kid: 7, keys: { '7': { ...entry, ...change } } });
    expect(() => openSigningSecret(ring({ verify_until: '2026-01-02T00:00:00Z' }), binding, sealed)).toThrow(SigningSecretError);
    expect(() => sealSigningSecret(ring({ valid_from: '2999-01-01T00:00:00Z' }), binding, secret)).toThrow(SigningSecretError);
    expect(() => openSigningSecret(syntheticKeyring(8), binding, sealed)).toThrow(SigningSecretError);
    expect(() => sealSigningSecret(keyring, binding, randomBytes(31))).toThrow(SigningSecretError);
  });
});
