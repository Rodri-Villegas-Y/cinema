import { api, type HomeFeed } from '../lib/api';
import { useAsync } from '../lib/use-async';
import { CinemaRow } from '../components/CinemaRow';
import { ErrorNotice, LoadingNotice } from '../components/Status';
import { TmdbAttribution } from '../components/TmdbAttribution';

export function DashboardScreen() {
  const state = useAsync<HomeFeed>(() => api.home(), 'catalog:home');

  return (
    <div className="page">
      <header className="pagehead">
        <h1 className="pagehead__title">What to watch</h1>
        <p className="pagehead__sub">
          Digital releases and this week&apos;s trending movies.
        </p>
      </header>

      {state.status === 'loading' && <LoadingNotice />}
      {state.status === 'error' && <ErrorNotice error={state.error} />}
      {state.status === 'ready' && (
        <>
          <CinemaRow
            title="New on digital"
            movies={state.data.newOnDigital}
            emptyLabel="No digital releases right now."
          />
          <CinemaRow
            title="Trending"
            movies={state.data.trending}
            emptyLabel="Nothing trending this week."
          />
        </>
      )}

      <TmdbAttribution />
    </div>
  );
}
