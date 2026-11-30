/** Attribution required by TMDB's API terms (shown on dashboard and detail). */
export const TMDB_ATTRIBUTION =
  'This product uses the TMDB API but is not endorsed or certified by TMDB.';

export function TmdbAttribution() {
  return (
    <footer className="attribution">
      <span className="attribution__mark" aria-hidden="true">
        TMDB
      </span>
      <span>{TMDB_ATTRIBUTION}</span>
    </footer>
  );
}
