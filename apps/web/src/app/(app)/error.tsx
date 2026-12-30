'use client';

import { Button } from '@waggle/ui';

/** The error itself stays in the server log. It could name a table or a person. */
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="wg-root app-notice">
      <main>
        <h1 className="app-title">This page could not be loaded</h1>
        <p className="wg-secondary">Nothing was changed. Try again, and tell an operator if it keeps happening.</p>
        {error.digest ? <p className="wg-secondary">Reference: <span className="wg-mono">{error.digest}</span></p> : null}
        <div className="wg-actions"><Button variant="primary" onClick={reset}>Try again</Button></div>
      </main>
    </div>
  );
}
