/**
 * TMDB image URLs.
 *
 * The backend proxies only the TMDB *API*; artwork is fetched by the browser
 * straight from the TMDB image CDN (the TV has internet access). The base is
 * overridable for offline/mirror setups.
 */

const DEFAULT_IMAGE_BASE = 'https://image.tmdb.org/t/p';

const imageBase =
  (import.meta.env.VITE_TMDB_IMAGE_BASE as string | undefined) ||
  DEFAULT_IMAGE_BASE;

/** Poster size: 2:3, enough for a ~200 px card at devicePixelRatio 1.25. */
export const POSTER_SIZE = 'w342';
/** Backdrop size for the detail header. */
export const BACKDROP_SIZE = 'w780';
/** Profile size for the "Main cast" avatars (S14). */
export const PROFILE_SIZE = 'w185';

function build(size: string, path: string | null): string | null {
  if (!path) return null;
  return `${imageBase.replace(/\/+$/, '')}/${size}${path}`;
}

export function posterUrl(path: string | null): string | null {
  return build(POSTER_SIZE, path);
}

export function backdropUrl(path: string | null): string | null {
  return build(BACKDROP_SIZE, path);
}

/** Cast photo; `null` when TMDB has none (the initials stand in). */
export function profileUrl(path: string | null): string | null {
  return build(PROFILE_SIZE, path);
}
