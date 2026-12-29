import { ed25519 } from '@noble/curves/ed25519.js';
import { decodeKey32 } from '@waggle/contracts';
import { v7 as uuidv7 } from 'uuid';
import type { SimulatorKeys } from './keys';

export interface IncompleteAssertionInput {
  key: Pick<SimulatorKeys['assertion'], 'kid' | 'privateKeyB64'>;
  orgId: string;
  programKey: string;
  /** The Waggle user on whose behalf the request is made. */
  userId: string;
  now: Date;
}

/**
 * Waggle's side of POST /incomplete: the Ed25519 assertion that is valid for 60 seconds (V3 §4.3). Send it in
 * INCOMPLETE_ASSERTION_HEADER, next to the service token in Authorization.
 */
export function mintIncompleteAssertion({ key, orgId, programKey, userId, now }: IncompleteAssertionInput): string {
  const iat = Math.floor(now.getTime() / 1000);
  const claims = {
    iss: 'waggle-web',
    aud: 'waggle-origin-incomplete',
    jti: uuidv7(),
    sub: userId,
    org_id: orgId,
    program_key: programKey,
    role: 'outreach',
    iat,
    exp: iat + 60,
  };
  const signed = `${encode({ alg: 'EdDSA', kid: key.kid, typ: 'JWT' })}.${encode(claims)}`;
  const signature = ed25519.sign(Buffer.from(signed), decodeKey32(key.privateKeyB64));
  return `${signed}.${Buffer.from(signature).toString('base64url')}`;
}

function encode(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
