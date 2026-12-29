import { generateKeyPairSync, randomBytes } from 'node:crypto';
import type { HmacKeyEntry, HmacKeyring, SubjectHmacKeyring } from '@waggle/contracts';

/** Everything a simulated origin holds, plus the two secrets that in production only Waggle has. */
export interface SimulatorKeys {
  /** CLICK_REF_ORIGIN_KEYS_JSON[org] */
  origin: HmacKeyring;
  /** Waggle's: CLICK_REF_EDGE_KEYS_JSON[org]. The origin sees it through the registry snapshot. */
  edge: HmacKeyring;
  /** COOKIE_HMAC_KEYS_JSON[org][program] */
  cookie: HmacKeyring;
  /** SUBJECT_HMAC_KEYS_JSON */
  subject: SubjectHmacKeyring;
  /** INCOMPLETE_SERVICE_TOKEN */
  incompleteServiceToken: string;
  /** The private half is Waggle's: INCOMPLETE_ASSERTION_PRIVATE_KEY_B64. */
  assertion: { kid: string; privateKeyB64: string; publicKeyB64: string };
}

/** Fresh keys on every call, so that none is ever written down. */
export function generateSimulatorKeys(): SimulatorKeys {
  return {
    origin: keyring(),
    edge: keyring(),
    cookie: keyring(),
    subject: { active_version: 'v1', keys: { v1: keyEntry() } },
    incompleteServiceToken: randomBytes(32).toString('base64url'),
    assertion: assertionKeys(),
  };
}

function keyring(): HmacKeyring {
  return { active_kid: 1, keys: { '1': keyEntry() } };
}

function keyEntry(): HmacKeyEntry {
  return { key_b64: randomBytes(32).toString('base64url'), valid_from: '2026-01-01T00:00:00Z', verify_until: null };
}

function assertionKeys(): SimulatorKeys['assertion'] {
  const { d, x } = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  if (d === undefined || x === undefined) throw new Error('unexpected Ed25519 key export');
  return { kid: 'simulated-1', privateKeyB64: d, publicKeyB64: x };
}
