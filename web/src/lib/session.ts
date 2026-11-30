/**
 * Session expiry fan-out.
 *
 * Every screen can be the one that discovers the httpOnly session cookie is
 * gone (the backend answers 401). The API client reports it here, and the app
 * shell — the only component that owns the auth state — shows the login
 * screen. A plain listener set keeps it testable outside a DOM.
 */

type Listener = () => void;

const listeners = new Set<Listener>();

/** Called by the API client on a 401 that is not a failed login attempt. */
export function expireSession(): void {
  for (const listener of [...listeners]) listener();
}

/** Subscribe; returns the unsubscribe function. */
export function onSessionExpired(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
