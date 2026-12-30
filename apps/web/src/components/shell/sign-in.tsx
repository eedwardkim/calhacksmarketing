'use client';

import { Banner, Button, type ButtonVariant } from '@waggle/ui';
import { useState } from 'react';

const SignInUrl = (body: unknown): string | null =>
  typeof body === 'object' && body !== null && 'url' in body && typeof body.url === 'string' && body.url.startsWith('https://') ? body.url : null;

/** Starts the Google sign-in and comes back to this page. Also refreshes auth_time for a step-up check. */
export function SignInButton({ children = 'Sign in with Google', variant = 'primary' }: { children?: string; variant?: ButtonVariant }) {
  const [state, setState] = useState<'idle' | 'pending' | 'failed'>('idle');

  async function signIn() {
    setState('pending');
    try {
      const response = await fetch('/api/auth/sign-in/social', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'google', callbackURL: `${window.location.pathname}${window.location.search}` }),
      });
      const url = response.ok ? SignInUrl(await response.json()) : null;
      if (!url) throw new Error('no sign-in url');
      window.location.assign(url);
    } catch {
      setState('failed');
    }
  }

  return (
    <>
      <Button variant={variant} disabled={state === 'pending'} onClick={() => void signIn()}>{children}</Button>
      {state === 'failed' ? <Banner tone="error" live>Sign-in is not available right now. Try again in a moment.</Banner> : null}
    </>
  );
}

export function SignOutButton() {
  const [failed, setFailed] = useState(false);

  async function signOut() {
    const response = await fetch('/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => null);
    if (response?.ok) window.location.reload();
    else setFailed(true);
  }

  return (
    <>
      <Button variant="plain" onClick={() => void signOut()}>Sign out</Button>
      {failed ? <span className="wg-error" role="alert">Sign-out failed. Try again.</span> : null}
    </>
  );
}
