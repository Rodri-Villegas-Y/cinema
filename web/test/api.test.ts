import { describe, it, expect } from 'vitest';
import {
  API_PATHS,
  genresPath,
  homePath,
  loginPath,
  logoutPath,
  mePath,
  movieListPath,
  moviePath,
  searchPath,
} from '../src/lib/api';

describe('api paths', () => {
  it('keeps every path relative to the same origin', () => {
    const paths = [
      ...Object.values(API_PATHS),
      movieListPath({}),
      searchPath('hope'),
      moviePath(603),
    ];
    for (const path of paths) {
      expect(path.startsWith('/api/'), path).toBe(true);
    }
  });

  it('exposes the documented endpoints', () => {
    expect(loginPath).toBe('/api/auth/login');
    expect(logoutPath).toBe('/api/auth/logout');
    expect(mePath).toBe('/api/auth/me');
    expect(homePath).toBe('/api/catalog/home');
    expect(genresPath).toBe('/api/catalog/genres');
  });

  it('builds movie list queries, always with a page', () => {
    expect(movieListPath({})).toBe('/api/catalog/movies?page=1');
    expect(movieListPath({ page: 2 })).toBe('/api/catalog/movies?page=2');
    expect(movieListPath({ genreId: 53, originCountry: 'KR' })).toBe(
      '/api/catalog/movies?genreId=53&originCountry=KR&page=1',
    );
  });

  it('reaches the Korean thriller example', () => {
    const path = movieListPath({ genreId: 53, originCountry: 'KR' });
    expect(path).toContain('genreId=53');
    expect(path).toContain('originCountry=KR');
  });

  it('encodes search terms', () => {
    expect(searchPath('hope 2026 & co')).toBe(
      '/api/catalog/search?q=hope%202026%20%26%20co',
    );
  });

  it('builds movie detail paths', () => {
    expect(moviePath(603)).toBe('/api/catalog/movie/603');
  });
});
