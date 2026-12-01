import { useEffect, useState } from 'react';

export type AsyncState<T> =
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; error: unknown };

/**
 * Loads data for a key that identifies the request (e.g. `movie:603`).
 *
 * The key — not the closure — decides when to reload: callers pass a fresh
 * arrow function each render, so depending on it would loop forever.
 */
export function useAsync<T>(
  load: () => Promise<T>,
  key: string,
  /**
   * Bump it to refetch SILENTLY (the previous data stays on screen, no
   * loading flash): live updates use it so the page changes in place (L53).
   */
  refresh = 0,
): AsyncState<T> {
  const [state, setState] = useState<AsyncState<T>>({ status: 'loading' });

  useEffect(() => {
    let alive = true;
    setState({ status: 'loading' });
    load().then(
      (data) => {
        if (alive) setState({ status: 'ready', data });
      },
      (error: unknown) => {
        if (alive) setState({ status: 'error', error });
      },
    );
    return () => {
      alive = false;
    };
    // The key is the dependency on purpose: `load` is a new closure every
    // render and depending on it would reload forever.
  }, [key]);

  useEffect(() => {
    if (refresh === 0) return;
    let alive = true;
    load().then(
      (data) => {
        if (alive) setState({ status: 'ready', data });
      },
      () => {
        // Keep what is on screen; the next push or reload retries.
      },
    );
    return () => {
      alive = false;
    };
    // Only a bump of `refresh` refetches here (see the key effect above).
  }, [refresh]);

  return state;
}
