'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, type ApiErrorBody } from './api';

export interface ApiState<T> {
  data?: T;
  error?: ApiErrorBody;
  loading: boolean;
  /** Loads the path again (after an action). */
  refetch(): void;
}

const asError = (e: unknown): ApiErrorBody =>
  (e as ApiErrorBody)?.error
    ? (e as ApiErrorBody)
    : { error: { code: 'http_error', message: 'Something went wrong. Try again.' } };

/** GETs `path` with the session cookie (null: nothing yet) and keeps loading / error / data. */
export function useApi<T>(path: string | null): ApiState<T> {
  const [state, setState] = useState<{ data?: T; error?: ApiErrorBody; loading: boolean }>({
    loading: path !== null,
  });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (path === null) return;
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    api<T>(path).then(
      (data) => live && setState({ data, loading: false }),
      (e: unknown) => live && setState({ error: asError(e), loading: false }),
    );
    return () => {
      live = false;
    };
  }, [path, tick]);
  const refetch = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, refetch };
}

/** Whether an error means "this isn't yours or doesn't exist" (shown as one message). */
export const isNotFound = (e?: ApiErrorBody) =>
  e?.error.code === 'not_found' || e?.error.code === 'forbidden';
