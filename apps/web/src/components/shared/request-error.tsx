'use client';

import { Banner } from '@waggle/ui';
import type { ApiClientError } from '../../lib/api-client';
import { SignInButton } from '../shell/sign-in';

const NEEDS_SIGN_IN = new Set(['step_up_required', 'unauthorized']);

/** The copy comes from the server. Where a new sign-in is the way out, it offers one. */
export function RequestError({ error }: { error: ApiClientError | null }) {
  if (!error) return null;
  return (
    <Banner tone="error" live>
      <p>{error.message}</p>
      {NEEDS_SIGN_IN.has(error.code) ? <div className="wg-actions"><SignInButton variant="secondary">Sign in again</SignInButton></div> : null}
    </Banner>
  );
}
