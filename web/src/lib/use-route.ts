import { useSyncExternalStore } from 'react';
import { NAVIGATE_EVENT, parseRoute, type Route } from './routes';

/**
 * Tiny history-based router.
 *
 * `pushState` fires no event, so navigation also dispatches `NAVIGATE_EVENT`
 * and every mounted consumer re-reads the location.
 */

function subscribe(onChange: () => void): () => void {
  window.addEventListener('popstate', onChange);
  window.addEventListener(NAVIGATE_EVENT, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(NAVIGATE_EVENT, onChange);
  };
}

function readLocation(): string {
  return `${window.location.pathname}${window.location.search}`;
}

// `useSyncExternalStore` needs a stable snapshot: only a real change may
// produce a new string.
let snapshot = readLocation();

function getSnapshot(): string {
  const current = readLocation();
  if (current !== snapshot) snapshot = current;
  return snapshot;
}

function getServerSnapshot(): string {
  return '/';
}

export function useLocation(): string {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export function useRoute(): Route {
  return parseRoute(useLocation());
}

export function navigate(
  to: string,
  options: { replace?: boolean } = {},
): void {
  if (options.replace) window.history.replaceState(null, '', to);
  else window.history.pushState(null, '', to);
  window.dispatchEvent(new Event(NAVIGATE_EVENT));
}
