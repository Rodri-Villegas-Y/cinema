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

  return state;
}
