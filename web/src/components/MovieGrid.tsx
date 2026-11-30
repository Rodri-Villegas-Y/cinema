import type { Movie } from '../lib/api';
import { MovieCard } from './MovieCard';

/** Vertical grid for Browse results; the page scrolls, not the grid. */
export function MovieGrid({ movies }: { movies: Movie[] }) {
  if (movies.length === 0) {
    return <p className="notice">No movies match these filters.</p>;
  }
  return (
    <div className="grid">
      {movies.map((movie) => (
        <MovieCard key={movie.id} movie={movie} />
      ))}
    </div>
  );
}
