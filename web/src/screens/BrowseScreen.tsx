import { useEffect, useState, type FormEvent } from 'react';
import { api, type Genre, type MoviePage } from '../lib/api';
import { browseHref, type BrowseFilters } from '../lib/routes';
import { navigate } from '../lib/use-route';
import { useAsync } from '../lib/use-async';
import { GenreDropdown } from '../components/GenreDropdown';
import { MovieGrid } from '../components/MovieGrid';
import { ErrorNotice, LoadingNotice } from '../components/Status';

/** The example flow from the spec: Korean thrillers. */
const KOREAN_THRILLER: BrowseFilters = {
  genreId: 53,
  originCountry: 'KR',
  q: null,
};

function normalizeCountry(value: string): string | null {
  const code = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

export function BrowseScreen({ filters }: { filters: BrowseFilters }) {
  const [countryDraft, setCountryDraft] = useState(filters.originCountry ?? '');
  const [queryDraft, setQueryDraft] = useState(filters.q ?? '');
  const [page, setPage] = useState(1);

  const isSearch = filters.q !== null;
  const filterKey = `${filters.genreId}:${filters.originCountry}:${filters.q}`;

  // The URL is the single source of truth: when it changes, drafts follow and
  // pagination restarts (a new filter set starts at page 1).
  useEffect(() => {
    setCountryDraft(filters.originCountry ?? '');
    setQueryDraft(filters.q ?? '');
    setPage(1);
  }, [filterKey]);

  const genresState = useAsync<Genre[]>(() => api.genres(), 'catalog:genres');

  const resultsKey = isSearch
    ? `search:${filters.q}`
    : `movies:${filters.genreId}:${filters.originCountry}:${page}`;
  const searchTerm = filters.q;
  const resultsState = useAsync<MoviePage>(() => {
    if (searchTerm !== null) return api.search(searchTerm);
    return api.movies({
      genreId: filters.genreId,
      originCountry: filters.originCountry,
      page,
    });
  }, resultsKey);

  const applyFilters = (event: FormEvent) => {
    event.preventDefault();
    navigate(
      browseHref({
        genreId: filters.genreId,
        originCountry: normalizeCountry(countryDraft),
        q: queryDraft.trim() || null,
      }),
    );
  };

  return (
    <div className="page">
      <header className="pagehead">
        <h1 className="pagehead__title">Browse movies</h1>
        <p className="pagehead__sub">
          Filter by genre, origin country, or search by title.
        </p>
      </header>

      <form className="filters" onSubmit={applyFilters}>
        {genresState.status === 'ready' ? (
          <GenreDropdown
            genres={genresState.data}
            selected={filters.genreId}
            onSelect={(genreId) =>
              navigate(
                browseHref({
                  genreId,
                  originCountry: filters.originCountry,
                  q: filters.q,
                }),
              )
            }
          />
        ) : (
          <div className="field">
            <span className="field__label">Genre</span>
            <span className="field__static">
              {genresState.status === 'error' ? 'unavailable' : 'loading…'}
            </span>
          </div>
        )}

        <label className="field">
          <span className="field__label">Origin country</span>
          <input
            className="field__input field__input--short"
            value={countryDraft}
            onChange={(event) => setCountryDraft(event.target.value)}
            placeholder="e.g. KR"
            maxLength={2}
            aria-label="Origin country code"
            spellCheck={false}
          />
        </label>

        <label className="field field--grow">
          <span className="field__label">Search</span>
          <input
            className="field__input"
            value={queryDraft}
            onChange={(event) => setQueryDraft(event.target.value)}
            placeholder="Movie title"
            aria-label="Search movie title"
          />
        </label>

        <div className="filters__actions">
          <button type="submit" className="btn btn--primary">
            Apply filters
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => navigate(browseHref(KOREAN_THRILLER))}
          >
            Korean thrillers
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => navigate('/browse')}
          >
            Reset
          </button>
        </div>
      </form>

      {resultsState.status === 'loading' && <LoadingNotice />}
      {resultsState.status === 'error' && (
        <ErrorNotice error={resultsState.error} />
      )}
      {resultsState.status === 'ready' && (
        <>
          <p className="results__count">
            {resultsState.data.totalResults} results
            {isSearch ? ` for “${filters.q}”` : ''}
          </p>
          <MovieGrid movies={resultsState.data.results} />
          {!isSearch && resultsState.data.totalPages > 1 && (
            <div className="pager">
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => setPage((current) => Math.max(1, current - 1))}
                disabled={page <= 1}
              >
                ‹ Previous
              </button>
              <span className="pager__state">
                Page {page} of {resultsState.data.totalPages}
              </span>
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => setPage((current) => current + 1)}
                disabled={page >= resultsState.data.totalPages}
              >
                Next ›
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
