// Open /test/watched.browser.html?theme=videoclub (or classic) in Vite: the
// real screen and CSS with fixture data, never a live library.
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../src/styles.css';
import '../src/themes.css';
import { TopBar } from '../src/components/TopBar';
import { WatchedScreen } from '../src/screens/WatchedScreen';
import { api } from '../src/lib/api';

document.documentElement.dataset.theme =
  new URLSearchParams(location.search).get('theme') ?? 'classic';

const titles = [
  'Suzume', 'The Batman', 'Thor: Love and Thunder', 'Parasite', 'Oldboy',
  'Dune', 'Arrival', 'Alien', 'Whiplash', 'Amélie', 'Stalker', 'Solaris',
  'Everything Everywhere All at Once', 'Perfect Days', 'Daisies', 'La Haine',
  'Sisu', 'Chappie', 'Shame', 'Pandemonium',
];
const films = titles.map((title, index) => ({
  tmdbId: index + 1,
  title,
  // Twelve in 2026 (carousel), then one film per year (lazy rows).
  runtime: 120,
  genres: ['Drama', 'Thriller'],
  country: 'KR',
  rating: 5 + (index % 5),
  posterPath: null,
  directors: ['Denis Villeneuve'],
  cast: ['Song Kang-ho', 'Tang Wei'],
  year: 2026 - (index < 12 ? 0 : index - 11),
  releaseDate: `${2026 - (index < 12 ? 0 : index - 11)}-${String(12 - (index % 12)).padStart(2, '0')}-10`,
}));
api.watchedOverview = async () => ({
  total: films.length,
  withMeta: films.length,
  minutes: films.length * 120,
  genres: [{ name: 'Drama', count: 9 }, { name: 'Thriller', count: 5 }],
  directors: [
    { name: 'Denis Villeneuve', count: 3 },
    { name: 'Park Chan-wook', count: 3 },
  ],
  actors: [{ name: 'Song Kang-ho', count: 4 }],
  films,
});
api.movie = async (id) => ({
  id,
  originalTitle: 'すずめの戸締まり',
  overview: 'Suzume, a 17-year-old who lives with her aunt, meets a young man looking for a door. She follows him to an abandoned resort in the mountains and finds it standing alone among the ruins. '.repeat(3),
  directors: [{ id: 74091, name: 'Makoto Shinkai' }],
  cast: ['Saki Miyashita', 'Katsuyuki Konishi', 'Taku Yashiro', 'Rui Tanabe',
    'Norio Wakamoto', 'Fuka Izumi', 'Sumire Uesaka'].map((name, order) => ({
    id: order + 1, name, character: 'Maggie (voice)', profilePath: null, order,
  })),
});
createRoot(document.querySelector('#stage')).render(
  <>
    <TopBar route={{ name: 'watched' }} />
    <WatchedScreen />
  </>,
);
