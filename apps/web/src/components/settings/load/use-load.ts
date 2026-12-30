'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type ApiClient, ApiClientError, createApiClient } from '../../../lib/api-client';

export const useApi = (orgId: string): ApiClient => useMemo(() => createApiClient(orgId), [orgId]);

export interface LoadState<T> {
  /** The last answer. It stays while a newer one is on its way, so the page does not jump. */
  data: T | null;
  loading: boolean;
  error: ApiClientError | null;
  /** Settles when the new data is shown or the request has failed. */
  reload: () => Promise<void>;
}

/** Loads on mount and again whenever `load` changes, so memoize it. */
export function useLoad<T>(load: (signal: AbortSignal) => Promise<T>): LoadState<T> {
  const [state, setState] = useState<Omit<LoadState<T>, 'reload'>>({ data: null, loading: true, error: null });
  const latest = useRef<AbortController>(undefined);

  const reload = useCallback(async () => {
    latest.current?.abort();
    const { signal } = (latest.current = new AbortController());
    setState((current) => ({ ...current, loading: true, error: null }));
    try {
      const data = await load(signal);
      if (!signal.aborted) setState({ data, loading: false, error: null });
    } catch (failure) {
      if (signal.aborted) return;
      const error = failure instanceof ApiClientError ? failure : new ApiClientError(0, 'unexpected_error', 'Something went wrong. Try again in a moment.');
      setState((current) => ({ ...current, loading: false, error }));
    }
  }, [load]);

  useEffect(() => {
    void reload();
    return () => latest.current?.abort();
  }, [reload]);

  return { ...state, reload };
}
