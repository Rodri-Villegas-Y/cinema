import { useEffect, useState, type FormEvent } from 'react';
import {
  api,
  type Genre,
  type LibraryItem,
  type MoviePage,
} from '../lib/api';
import { findLibraryItem } from '../lib/library';
import { watchedSet } from '../lib/watched';
import {
  browseHref,
  type BrowseFilters,
  type PersonFilter,
} from '../lib/routes';
import { navigate } from '../lib/use-route';
import { useAsync } from '../lib/use-async';
import { useLiveVersion } from '../lib/live';
import { GenreDropdown } from '../components/GenreDropdown';
import { MovieGrid } from '../components/MovieGrid';
import { PersonPicker } from '../components/PersonPicker';
import { RemoveDialog } from '../components/RemoveDialog';
import { ErrorNotice, LoadingNotice } from '../components/Status';

function normalizeCountry(value: string): string | null {
  const code = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

/** A draft year is used only when it is a 4-digit year. */
function readYearDraft(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d{4}$/.test(trimmed)) return null;
  const year = Number(trimmed);
  return year >= 1000 && year <= 9999 ? year : null;
}

/**
 * The year range of a set of drafts. A reversed range is swapped instead of
 * sent: the backend rejects `yearFrom > yearTo` (S13).
 */
function normalizeYears(
  fromDraft: string,
  toDraft: string,
): { yearFrom: number | null; yearTo: number | null } {
  const from = readYearDraft(fromDraft);
  const to = readYearDraft(toDraft);
  if (from !== null && to !== null && from > to) {
    return { yearFrom: to, yearTo: from };
  }
  return { yearFrom: from, yearTo: to };
}

/** One removable "active filter" chip. */
interface FilterChip {
  key: string;
  label: string;
  /** Accessible name of the × button. */
  removeLabel: string;
  clear: () => void;
}

function yearLabel(from: number | null, to: number | null): string | null {
  if (from !== null && to !== null) return `${from}–${to}`;
  if (from !== null) return `From ${from}`;
  if (to !== null) return `Up to ${to}`;
  return null;
}

export function BrowseScreen({ filters }: { filters: BrowseFilters }) {
  // The URL is the single source of truth for every filter AND the page
  // (S4): opening a movie and pressing Back re-renders the same filtered
  // page, because nothing here holds the page in component state.
  const [countryDraft, setCountryDraft] = useState(filters.originCountry ?? '');
  const [yearFromDraft, setYearFromDraft] = useState(
    filters.yearFrom === null ? '' : String(filters.yearFrom),
  );
  const [yearToDraft, setYearToDraft] = useState(
    filters.yearTo === null ? '' : String(filters.yearTo),
  );
  const [queryDraft, setQueryDraft] = useState(filters.q ?? '');

  const isSearch = filters.q !== null;

  // Text drafts follow the URL (Back/Forward, a chip, a person pick).
  const draftKey = [
    filters.originCountry ?? '',
    filters.yearFrom ?? '',
    filters.yearTo ?? '',
    filters.q ?? '',
  ].join('|');
  useEffect(() => {
    setCountryDraft(filters.originCountry ?? '');
    setYearFromDraft(filters.yearFrom === null ? '' : String(filters.yearFrom));
    setYearToDraft(filters.yearTo === null ? '' : String(filters.yearTo));
    setQueryDraft(filters.q ?? '');
  }, [draftKey]);

  const genresState = useAsync<Genre[]>(() => api.genres(), 'catalog:genres');

  const resultsKey = isSearch
    ? `search:${filters.q}`
    : [
        'movies',
        filters.genreId ?? '',
        filters.originCountry ?? '',
        filters.yearFrom ?? '',
        filters.yearTo ?? '',
        filters.cast?.id ?? '',
        filters.director?.id ?? '',
        filters.page,
      ].join(':');
  const searchTerm = filters.q;
  const resultsState = useAsync<MoviePage>(() => {
    if (searchTerm !== null) return api.search(searchTerm);
    return api.movies({
      genreId: filters.genreId,
      originCountry: filters.originCountry,
      yearFrom: filters.yearFrom,
      yearTo: filters.yearTo,
      castId: filters.cast?.id ?? null,
      directorId: filters.director?.id ?? null,
      page: filters.page,
    });
  }, resultsKey);

  /** Any filter change goes back to page 1; the page itself is kept. */
  const applyChange = (patch: Partial<BrowseFilters>) => {
    navigate(browseHref({ ...filters, ...patch, page: 1 }));
  };

  // S6: which results are in the library, so each card can show the pill and
  // the ✓/+ toggle. It refetches on pushed changes and after an add/remove.
  const [libraryVersion, setLibraryVersion] = useState(0);
  const live = useLiveVersion(['item.changed', 'item.subtitles']);
  const libraryState = useAsync<LibraryItem[]>(
    () => api.libraryItems().then((library) => library.items),
    `library:items:${libraryVersion}`,
    live,
  );
  const libraryItems = libraryState.status === 'ready' ? libraryState.data : [];
  const libraryIds = new Set(libraryItems.map((item) => item.tmdbId));
  // S19: the eye pill of a poster. Fetched next to the library rows: the mark
  // exists for movies that are not in the library too.
  const [watchedVersion, setWatchedVersion] = useState(0);
  const watchedState = useAsync<number[]>(
    () => api.watchedIds().then((watched) => watched.tmdbIds),
    `library:watched:${watchedVersion}`,
    live,
  );
  const watchedIds = watchedSet(
    watchedState.status === 'ready' ? watchedState.data : [],
  );
  const [removalTarget, setRemovalTarget] = useState<LibraryItem | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [libraryError, setLibraryError] = useState<unknown>(null);

  /**
   * In the library → ask what to delete (S7); otherwise add it without a
   * download (S6). Removing never happens straight from the card.
   */
  const toggleLibrary = (tmdbId: number) => {
    const tracked = findLibraryItem(libraryItems, tmdbId);
    if (tracked) {
      setRemovalTarget(tracked);
      return;
    }
    setBusyId(tmdbId);
    setLibraryError(null);
    api.addToLibrary(tmdbId).then(
      () => {
        setBusyId(null);
        setLibraryVersion((version) => version + 1);
      },
      (error: unknown) => {
        setBusyId(null);
        setLibraryError(error);
      },
    );
  };

  const [watchedBusyId, setWatchedBusyId] = useState<number | null>(null);

  /** Flip the watched mark straight from the poster, without opening Detail. */
  const toggleWatched = (tmdbId: number) => {
    const write = watchedIds.has(tmdbId)
      ? api.unmarkWatched(tmdbId)
      : api.markWatched(tmdbId);
    setWatchedBusyId(tmdbId);
    setLibraryError(null);
    write.then(
      () => {
        setWatchedBusyId(null);
        setWatchedVersion((version) => version + 1);
      },
      (error: unknown) => {
        setWatchedBusyId(null);
        setLibraryError(error);
      },
    );
  };

  const goToPage = (page: number) => {
    navigate(browseHref({ ...filters, page }));
  };

  const applyFilters = (event: FormEvent) => {
    event.preventDefault();
    applyChange({
      originCountry: normalizeCountry(countryDraft),
      ...normalizeYears(yearFromDraft, yearToDraft),
      q: queryDraft.trim() || null,
    });
  };

  const reset = () => navigate('/browse');

  const genres = genresState.status === 'ready' ? genresState.data : [];
  const genreName =
    filters.genreId === null
      ? null
      : (genres.find((genre) => genre.id === filters.genreId)?.name ??
        `Genre ${filters.genreId}`);

  const chips: FilterChip[] = [];
  if (filters.genreId !== null && genreName !== null) {
    chips.push({
      key: 'genre',
      label: genreName,
      removeLabel: 'Remove genre filter',
      clear: () => applyChange({ genreId: null }),
    });
  }
  if (filters.originCountry !== null) {
    chips.push({
      key: 'country',
      label: filters.originCountry,
      removeLabel: 'Remove origin country filter',
      clear: () => applyChange({ originCountry: null }),
    });
  }
  const years = yearLabel(filters.yearFrom, filters.yearTo);
  if (years !== null) {
    chips.push({
      key: 'years',
      label: years,
      removeLabel: 'Remove year range filter',
      clear: () => applyChange({ yearFrom: null, yearTo: null }),
    });
  }
  if (filters.cast !== null) {
    chips.push({
      key: 'cast',
      label: `With ${filters.cast.name || `#${filters.cast.id}`}`,
      removeLabel: 'Remove actor filter',
      clear: () => applyChange({ cast: null }),
    });
  }
  if (filters.director !== null) {
    chips.push({
      key: 'director',
      label: `Directed by ${filters.director.name || `#${filters.director.id}`}`,
      removeLabel: 'Remove director filter',
      clear: () => applyChange({ director: null }),
    });
  }
  if (filters.q !== null) {
    chips.push({
      key: 'q',
      label: `“${filters.q}”`,
      removeLabel: 'Remove title search',
      clear: () => applyChange({ q: null }),
    });
  }

  const pickCast = (person: PersonFilter | null) => applyChange({ cast: person });
  const pickDirector = (person: PersonFilter | null) =>
    applyChange({ director: person });

  return (
    <div className="page">
      <header className="pagehead">
        <h1 className="pagehead__title">Browse movies</h1>
        <p className="pagehead__sub">
          Filter by genre, origin country, year range, cast or director, or
          search by title. The URL keeps the filters and the page.
        </p>
      </header>

      <form className="filters" onSubmit={applyFilters}>
        {genresState.status === 'ready' ? (
          <GenreDropdown
            genres={genresState.data}
            selected={filters.genreId}
            onSelect={(genreId) => applyChange({ genreId })}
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

        <div className="field">
          <span className="field__label" id="browse-years">
            Years
          </span>
          <div className="range" role="group" aria-labelledby="browse-years">
            <input
              className="field__input field__input--year"
              value={yearFromDraft}
              onChange={(event) => setYearFromDraft(event.target.value)}
              placeholder="From"
              inputMode="numeric"
              maxLength={4}
              aria-label="From year"
              spellCheck={false}
            />
            <span className="range__dash" aria-hidden="true">
              –
            </span>
            <input
              className="field__input field__input--year"
              value={yearToDraft}
              onChange={(event) => setYearToDraft(event.target.value)}
              placeholder="To"
              inputMode="numeric"
              maxLength={4}
              aria-label="To year"
              spellCheck={false}
            />
          </div>
        </div>

        <PersonPicker
          label="Actor / actress"
          placeholder="Add a person…"
          selected={filters.cast}
          onSelect={pickCast}
        />

        <PersonPicker
          label="Director"
          placeholder="Search a director…"
          selected={filters.director}
          onSelect={pickDirector}
        />

        <label className="field field--grow">
          <span className="field__label">Title</span>
          <input
            className="field__input"
            value={queryDraft}
            onChange={(event) => setQueryDraft(event.target.value)}
            placeholder="Search by title (ignores the other filters)"
            aria-label="Search movie title"
          />
        </label>

        <div className="filters__actions">
          <button type="submit" className="btn btn--primary">
            Apply filters
          </button>
          <button type="button" className="btn btn--ghost" onClick={reset}>
            Reset
          </button>
        </div>
      </form>

      {chips.length > 0 && (
        <div className="chips" aria-label="Active filters">
          {chips.map((chip) => (
            <span className="fchip" key={chip.key}>
              {chip.label}
              <button
                type="button"
                className="fchip__remove"
                onClick={chip.clear}
                aria-label={chip.removeLabel}
              >
                ×
              </button>
            </span>
          ))}
          <button type="button" className="linkbtn" onClick={reset}>
            Clear all
          </button>
        </div>
      )}

      {resultsState.status === 'loading' && <LoadingNotice />}
      {resultsState.status === 'error' && (
        <ErrorNotice error={resultsState.error} />
      )}
      {libraryError !== null && <ErrorNotice error={libraryError} />}
      {resultsState.status === 'ready' && (
        <>
          <p className="results__count">
            {resultsState.data.totalResults} results
            {isSearch ? ` for “${filters.q}”` : ''}
          </p>
          {resultsState.data.results.length === 0 ? (
            <p className="notice">No movies match these filters.</p>
          ) : (
            <MovieGrid
              movies={resultsState.data.results}
              libraryIds={libraryIds}
              watchedIds={watchedIds}
              onToggleLibrary={toggleLibrary}
              toggleBusyId={busyId}
              onToggleWatched={toggleWatched}
              watchedBusyId={watchedBusyId}
            />
          )}
          {!isSearch && resultsState.data.totalPages > 1 && (
            <div className="pager">
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => goToPage(filters.page - 1)}
                disabled={filters.page <= 1}
              >
                ‹ Previous
              </button>
              <span className="pager__state">
                Page {filters.page} of {resultsState.data.totalPages}
              </span>
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => goToPage(filters.page + 1)}
                disabled={filters.page >= resultsState.data.totalPages}
              >
                Next ›
              </button>
            </div>
          )}
        </>
      )}

      {removalTarget !== null && (
        <RemoveDialog
          item={removalTarget}
          onCancel={() => setRemovalTarget(null)}
          onRemoved={() => {
            setRemovalTarget(null);
            setLibraryVersion((version) => version + 1);
          }}
        />
      )}
    </div>
  );
}
