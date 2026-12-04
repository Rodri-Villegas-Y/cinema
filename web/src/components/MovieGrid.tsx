import type { Movie } from '../lib/api';
import { MovieCard } from './MovieCard';

interface MovieGridProps {
  movies: Movie[];
  /** TMDB ids of the movies already in the library (S6). */
  libraryIds?: Set<number>;
  /** TMDB ids of the movies marked watched (S19). */
  watchedIds?: Set<number>;
  /** Present → every card offers the +/✓ library toggle. */
  onToggleLibrary?: (tmdbId: number) => void;
  /** The movie whose add/remove is in flight, if any. */
  toggleBusyId?: number | null;
  /** Present → every card offers the eye toggle (mark watched / unwatched). */
  onToggleWatched?: (tmdbId: number) => void;
  /** The movie whose watched mark is being written, if any. */
  watchedBusyId?: number | null;
}

/** Vertical grid for Browse results; the page scrolls, not the grid. */
export function MovieGrid({
  movies,
  libraryIds,
  watchedIds,
  onToggleLibrary,
  toggleBusyId = null,
  onToggleWatched,
  watchedBusyId = null,
}: MovieGridProps) {
  if (movies.length === 0) {
    return <p className="notice">No movies match these filters.</p>;
  }
  return (
    <div className="grid">
      {movies.map((movie) => (
        <MovieCard
          key={movie.id}
          movie={movie}
          inLibrary={libraryIds?.has(movie.id) ?? false}
          watched={watchedIds?.has(movie.id) ?? false}
          onToggleLibrary={
            onToggleLibrary ? () => onToggleLibrary(movie.id) : undefined
          }
          toggleBusy={toggleBusyId === movie.id}
          onToggleWatched={
            onToggleWatched ? () => onToggleWatched(movie.id) : undefined
          }
          watchedBusy={watchedBusyId === movie.id}
        />
      ))}
    </div>
  );
}
