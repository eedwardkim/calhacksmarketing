import { RESERVED_SLUGS } from '@waggle/contracts/constants';
import { isValidRef7, normalizeBareRef7 } from '@waggle/contracts/ref-codec';
import { EdgePublishError } from './errors';

const MAX_CODE_LENGTH = 128;
const ALIAS = /^(?:[a-z0-9-]+\/)?[a-z0-9][a-z0-9_.-]*$/;
const RESERVED: ReadonlySet<string> = new Set(RESERVED_SLUGS);

/** The rules of V3 §2.1 that hold on every host. The database checks them too, but only when a row is written. */
export function assertCodeFormat(code: string): void {
  if (isValidRef7(code)) return;
  const [firstSegment = ''] = code.split('/');
  // The edge reads i and l as 1 and o as 0, so an alias that folds into the shape of a ref7 is never looked up as an alias.
  const isRef7Lookalike = normalizeBareRef7(code) !== null;
  if (code.length > MAX_CODE_LENGTH || !ALIAS.test(code) || RESERVED.has(firstSegment) || isRef7Lookalike) {
    throw new EdgePublishError('invalid_code');
  }
}

/** A shared host serves several organizations, so an alias there has to start with the slug of its own. */
export function assertBindingCode(code: string, scope: { isShared: boolean; orgSlug: string }): void {
  assertCodeFormat(code);
  if (scope.isShared && !isValidRef7(code) && !code.startsWith(`${scope.orgSlug}/`)) throw new EdgePublishError('invalid_code');
}
