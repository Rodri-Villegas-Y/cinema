import { useSyncExternalStore } from 'react';
import {
  backAction,
  NAVIGATE_EVENT,
  nextHistoryState,
  parseRoute,
  playerBackAction,
  type Route,
} from './routes';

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
  // A replace keeps the entry's depth; a push stacks one more app entry.
  if (options.replace)
    window.history.replaceState(window.history.state, '', to);
  else
    window.history.pushState(
      nextHistoryState(window.history.state, readLocation()),
      '',
      to,
    );
  window.dispatchEvent(new Event(NAVIGATE_EVENT));
}

/** Detail "Back": return to the previous app entry, or open Browse. */
export function goBack(): void {
  const action = backAction(window.history.state);
  if (action.kind === 'history') window.history.back();
  else navigate(action.to);
}

/** Player "Back" (L12): see `playerBackAction`. */
export function goBackFromPlayer(detailHref: string | null): void {
  const action = playerBackAction(window.history.state, detailHref);
  if (action.kind === 'history') window.history.back();
  else navigate(action.to, { replace: true });
}
