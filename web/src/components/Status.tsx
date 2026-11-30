import { ApiError } from '../lib/api';

export function LoadingNotice({ label = 'Loading…' }: { label?: string }) {
  return (
    <p className="notice" role="status">
      {label}
    </p>
  );
}

/** Turns an API failure into something a person can act on. */
export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 0) return 'Cannot reach the Cinema backend.';
    if (error.status === 401) return 'Session expired — sign in again.';
    if (error.status === 503) return 'TMDB is rate limited. Try again shortly.';
    if (error.status === 502) return 'TMDB is not reachable right now.';
    return `Request failed (${error.status}${error.code ? `: ${error.code}` : ''}).`;
  }
  return 'Something went wrong.';
}

export function ErrorNotice({ error }: { error: unknown }) {
  return (
    <p className="notice notice--error" role="alert">
      {describeError(error)}
    </p>
  );
}
