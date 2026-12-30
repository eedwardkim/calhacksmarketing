'use client';

import { useCallback, useRef, useState } from 'react';
import { ApiClientError } from '../../lib/api-client';

export interface RequestState {
  pending: boolean;
  error: ApiClientError | null;
  /** Runs one action at a time. Resolves to undefined after a failure, which is then in `error`. */
  run: <T>(action: () => Promise<T>) => Promise<T | undefined>;
  clear: () => void;
}

export function useRequest(): RequestState {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiClientError | null>(null);
  const busy = useRef(false);

  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    if (busy.current) return undefined; // a double click must not send twice
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      return await action();
    } catch (failure) {
      setError(failure instanceof ApiClientError ? failure : new ApiClientError(0, 'unexpected_error', 'Something went wrong. Try again in a moment.'));
      return undefined;
    } finally {
      busy.current = false;
      setPending(false);
    }
  }, []);

  return { pending, error, run, clear: useCallback(() => setError(null), []) };
}
