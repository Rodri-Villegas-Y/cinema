// Open /test/cinema-design.browser.html in Vite. Real TopBar, LibraryScreen and
// DetailScreen over in-memory data: no backend, session or live events.
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import '../src/styles.css';
import '../src/themes.css';
import { TopBar } from '../src/components/TopBar';
import { BrowseScreen } from '../src/screens/BrowseScreen';
import { DetailScreen } from '../src/screens/DetailScreen';
import { LibraryScreen } from '../src/screens/LibraryScreen';
import { api } from '../src/lib/api';
import { applyTheme } from '../src/lib/themes';
import { navigate, useRoute } from '../src/lib/use-route';

const fixtureUrl = location.pathname + location.search;

// Silent socket and no backend traffic, even from a method missed below.
window.WebSocket = class {
  close() {}
};
const realFetch = window.fetch.bind(window);
window.fetch = (input, init) =>
  String(input?.url ?? input).includes('/api/')
    ? Promise.reject(new Error('fixture: network blocked'))
    : realFetch(input, init);
// The app routes change the URL; restore it so a reload stays on the fixture.
window.addEventListener('pagehide', () =>
  history.replaceState(null, '', fixtureUrl),
);

let state = 'downloading';
let watched = [10];
let lists = [
  'Terror',
  'Japonesas',
  'Koreanas',
  'Drama',
  'Classics',
  'Sci-Fi',
  'Animation',
  'Comedy',
].map((name, index) => ({ id: index + 1, name, createdAt: 0 }));

const item = (id, title, listIds, extra = {}) => ({
  id,
  tmdbId: id,
  imdbId: null,
  mediaType: 'movie',
  title,
  year: 2019,
  posterPath: null,
  mediaState: 'ready',
  subtitleState: 'ready',
  qualityProfile: 'auto',
  selectedTitle: null,
  selectedInfoHash: null,
  selectedQuality: '1080p WEB-DL H.264',
  downloadPath: null,
  filePath: null,
  mediaReadyAt: 0,
  error: null,
  listIds,
  progress: null,
  upgrade: null,
  archivedAt: null,
  createdAt: 0,
  updatedAt: 0,
  ...extra,
});

const others = [
  'The Wailing',
  'Cure',
  'Memories of Murder',
  'Shoplifters',
  'Seven Samurai',
  'Stalker',
  'Paprika',
  'Tampopo',
  'Batman: Knightfall Part 2: Knightquest',
  'El último invierno',
  'Decision to Leave',
  'The Handmaiden',
  'Perfect Days',
  'The Host',
  'Burning',
  'The Lighthouse',
].map((title, index) =>
  item(
    index + 2,
    title,
    index < 8 ? [index + 1] : [],
    index === 9
      ? {
          mediaState: 'not-downloaded',
          subtitleState: 'none',
          mediaReadyAt: null,
          selectedQuality: null,
        }
      : {},
  ),
);

let detailLists = [1, 4];
const detailItem = () =>
  item(
    1,
    'Parasite',
    detailLists,
    state === 'downloading'
      ? {
          mediaState: 'downloading',
          subtitleState: 'none',
          mediaReadyAt: null,
          progress: {
            fraction: 0.99,
            downloadedBytes: 4.95e9,
            totalBytes: 5e9,
            etaSeconds: 42,
          },
        }
      : state === 'idle'
        ? { mediaState: 'not-downloaded', mediaReadyAt: null, selectedQuality: null }
        : {},
  );

const releases = ['1080p', '2160p'].map((resolution, index) => ({
  id: `fixture${index}`,
  name: `Parasite.2019.${resolution}.WEB-DL.H.264-FIX`,
  title: `Parasite.2019.${resolution}.WEB-DL.H.264-FIX`,
  indexer: 'Fixture',
  resolution,
  source: 'WEB-DL',
  codec: 'H.264',
  bitDepth: 8,
  audio: 'AAC',
  sizeBytes: 5e9 * (index + 1),
  size: 5e9 * (index + 1),
  seeders: 120 - index * 50,
  leechers: 4,
  languages: ['Korean'],
  recommended: index === 0,
  current: false,
  eligible: true,
  rejectedReason: null,
  score: 100 - index,
  year: 2019,
  group: 'FIX',
  proper: false,
  repack: false,
  complete: true,
}));

const blocked = async () => {
  throw new Error('fixture: not mocked');
};
for (const key of Object.keys(api)) {
  if (key !== 'subtitleUrl') api[key] = blocked;
}
// Preview the real filter controls against a fixed page, not a live index.
const samplePage = async () => ({
  page: 1,
  totalPages: 1,
  totalResults: 2,
  results: await Promise.all([api.movie(1), api.movie(2)]),
});
Object.assign(api, {
  movies: samplePage,
  search: samplePage,
  genres: async () => (await api.movie(1)).genres,
  searchPeople: async () => ({ results: [] }),
  movie: async (id) => ({
    id,
    tmdbId: id,
    title: others.find((entry) => entry.id === id)?.title ?? 'Parasite',
    originalTitle: '기생충',
    year: 2019,
    releaseDate: '2019-05-30',
    runtime: 133,
    voteAverage: 8.5,
    originalLanguage: 'ko',
    posterPath: null,
    backdropPath: null,
    genres: [
      { id: 1, name: 'Comedy' },
      { id: 2, name: 'Thriller' },
      { id: 3, name: 'Drama' },
    ],
    overview:
      'All unemployed, the Kim family takes peculiar interest in the wealthy Parks, until they get entangled in an unexpected incident.',
    directors: [{ id: 1, name: 'Bong Joon-ho' }],
    cast: [
      'Song Kang-ho',
      'Lee Sun-kyun',
      'Cho Yeo-jeong',
      'Choi Woo-shik',
    ].map((name, order) => ({
      id: order + 1,
      name,
      character: 'Cast',
      profilePath: null,
      order,
    })),
    trailerKey: 'fixture',
  }),
  availability: async () => ({ available: true, candidates: releases }),
  releases: async () => ({ releases }),
  libraryItems: async () => ({ items: [detailItem(), ...others] }),
  watchedIds: async () => ({ tmdbIds: [...watched] }),
  markWatched: async (tmdbId) => {
    watched = [...watched, tmdbId];
    return { tmdbId, watchedAt: 0 };
  },
  unmarkWatched: async (tmdbId) => {
    watched = watched.filter((id) => id !== tmdbId);
  },
  lists: async () => ({ lists: [...lists] }),
  createList: async (name) => {
    const list = { id: lists.length + 1, name, createdAt: 0 };
    lists = [...lists, list];
    return { list };
  },
  addToList: async (listId, itemId) => {
    const target = others.find((entry) => entry.id === itemId);
    if (target) target.listIds = [...target.listIds, listId];
    else detailLists = [...detailLists, listId];
  },
  removeFromList: async (listId, itemId) => {
    const target = others.find((entry) => entry.id === itemId);
    if (target) target.listIds = target.listIds.filter((id) => id !== listId);
    else detailLists = detailLists.filter((id) => id !== listId);
  },
  itemEvents: async () => ({
    events: [
      {
        id: 1,
        at: 0,
        stage: 'request',
        level: 'info',
        message: 'Download requested',
      },
      {
        id: 2,
        at: 60000,
        stage: 'download',
        level: 'info',
        message: 'Release selected',
      },
    ],
  }),
});

function Fixture() {
  const route = useRoute();
  const [theme, setTheme] = useState('videoclub');
  const [itemState, setItemState] = useState(state);
  const view = ['library', 'browse'].includes(route.name) ? route.name : 'detail';
  useEffect(() => applyTheme(document.documentElement, theme), [theme]);

  const button = (id, label, pressed, onClick) => (
    <button
      type="button"
      data-preview={id}
      aria-pressed={pressed}
      onClick={onClick}
    >
      {label}
    </button>
  );
  const pickState = (next) => {
    state = next;
    setItemState(next);
  };

  return (
    <>
      <div className="app">
        <TopBar
          route={route}
          userLabel="Signed in as admin"
          onSignOut={() => {}}
        />
        <main className="app__main">
          {view === 'library' ? (
            <LibraryScreen />
          ) : view === 'browse' ? (
            <BrowseScreen filters={route.filters} />
          ) : (
            <DetailScreen
              key={itemState}
              tmdbId={Number(location.pathname.split('/')[2]) || 1}
            />
          )}
        </main>
      </div>
      {createPortal(
        <details id="preview" open>
          <summary>Preview</summary>
          <div>
            {button('view-detail', 'Detail', view === 'detail', () =>
              navigate('/movie/1'),
            )}
            {button('view-library', 'Library', view === 'library', () =>
              navigate('/library'),
            )}
            {button('view-browse', 'Browse', view === 'browse', () =>
              navigate('/browse'),
            )}
          </div>
          <div>
            {button('theme-classic', 'Classic', theme === 'classic', () =>
              setTheme('classic'),
            )}
            {button('theme-videoclub', 'Videoclub', theme === 'videoclub', () =>
              setTheme('videoclub'),
            )}
          </div>
          <div>
            {button(
              'state-downloading',
              '99%',
              itemState === 'downloading',
              () => pickState('downloading'),
            )}
            {button('state-idle', 'Idle', itemState === 'idle', () =>
              pickState('idle'),
            )}
            {button('state-ready', 'Ready', itemState === 'ready', () =>
              pickState('ready'),
            )}
          </div>
        </details>,
        document.querySelector('#controls'),
      )}
    </>
  );
}

navigate('/movie/1', { replace: true });
createRoot(document.querySelector('#root')).render(<Fixture />);
