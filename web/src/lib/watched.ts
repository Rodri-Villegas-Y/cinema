/**
 * Watched marks (S19), stored by Cinema and keyed by the TMDB movie id.
 *
 * The backend is the source of truth (`GET /api/library/watched` returns the
 * ids); these helpers are the pure presentation rules: the set Browse,
 * Library and Detail look their posters up in, the eye pill's label, and the
 * button that marks a movie watched.
 */

/** The pill wording — a word, never only an eye glyph (S3/S19). */
export const WATCHED_PILL_LABEL = 'Watched';

/** The watched ids as a lookup for a grid of posters. */
export function watchedSet(tmdbIds: readonly number[]): Set<number> {
  return new Set(tmdbIds);
}

export function isWatched(
  tmdbIds: readonly number[],
  tmdbId: number,
): boolean {
  return tmdbIds.includes(tmdbId);
}

/**
 * The Detail toggle (S19): pressed = watched. The visible label is the one in
 * the approved `04-detail.html` ("Watched" / "Mark as watched"); the
 * accessible name says what clicking does, and `aria-pressed` carries the
 * state so it is never colour- or glyph-only.
 */
export interface WatchedToggle {
  pressed: boolean;
  glyph: string;
  label: string;
  ariaLabel: string;
}

export function watchedToggle(watched: boolean, title: string): WatchedToggle {
  return watched
    ? {
        pressed: true,
        glyph: '👁',
        label: WATCHED_PILL_LABEL,
        ariaLabel: `Mark ${title} as unwatched`,
      }
    : {
        pressed: false,
        glyph: '👁',
        label: 'Mark as watched',
        ariaLabel: `Mark ${title} as watched`,
      };
}
