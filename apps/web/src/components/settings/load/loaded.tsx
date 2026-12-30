'use client';

import { Button } from '@waggle/ui';
import type { ReactNode } from 'react';
import { RequestError } from '../../shared/request-error';
import type { LoadState } from './use-load';

/** `what` completes the sentence "Loading …". */
export function Loaded<T>({ state, what, children }: { state: LoadState<T>; what: string; children: (data: T) => ReactNode }) {
  return (
    <>
      {state.error ? (
        <>
          <RequestError error={state.error} />
          <div className="wg-actions"><Button onClick={() => void state.reload()}>Try again</Button></div>
        </>
      ) : null}
      {state.data !== null ? children(state.data) : state.loading ? <p role="status" className="wg-secondary">Loading {what}…</p> : null}
    </>
  );
}
