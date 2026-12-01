import { describe, it, expect } from 'vitest';
import { loadConfig } from '../src/config.js';

const BASE = { ADMIN_PASSWORD: 'secret' };

describe('config: storage split', () => {
  it('keeps configuration in DATA_DIR', () => {
    const config = loadConfig({ ...BASE, DATA_DIR: '/data' });

    expect(config.DATA_DIR).toBe('/data');
    // No separate media root configured: one tree, as before.
    expect(config.LIBRARY_DIR).toBe('/data');
  });

  it('accepts a separate LIBRARY_DIR for torrents and media', () => {
    // The compose file mounts DATA_ROOT at /data and MEDIA_ROOT at /library.
    const config = loadConfig({
      ...BASE,
      DATA_DIR: '/data',
      LIBRARY_DIR: '/library',
    });

    expect(config.DATA_DIR).toBe('/data');
    expect(config.LIBRARY_DIR).toBe('/library');
  });

  it('defaults both directories when neither is set', () => {
    const config = loadConfig({ ...BASE });

    expect(config.DATA_DIR).toBe('./data');
    expect(config.LIBRARY_DIR).toBe('./data');
  });

  it('rejects an empty LIBRARY_DIR', () => {
    expect(() =>
      loadConfig({ ...BASE, DATA_DIR: '/data', LIBRARY_DIR: '' }),
    ).toThrow(/Invalid configuration/);
  });
});
