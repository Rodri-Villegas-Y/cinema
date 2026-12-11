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

describe('config: torrent retention (T15a)', () => {
  it('defaults to seed to ratio 1.0 or 48 hours, then purge', () => {
    const config = loadConfig({ ...BASE });

    expect(config.TORRENT_AFTER_IMPORT).toBe('ratio');
    expect(config.TORRENT_SEED_RATIO).toBe(1);
    expect(config.TORRENT_SEED_MAX_HOURS).toBe(48);
    expect(config.TORRENT_RETENTION_DRY_RUN).toBe(false);
  });

  it('parses the three modes and the numeric limits', () => {
    expect(
      loadConfig({ ...BASE, TORRENT_AFTER_IMPORT: 'keep' })
        .TORRENT_AFTER_IMPORT,
    ).toBe('keep');
    expect(
      loadConfig({ ...BASE, TORRENT_AFTER_IMPORT: 'remove' })
        .TORRENT_AFTER_IMPORT,
    ).toBe('remove');

    const tuned = loadConfig({
      ...BASE,
      TORRENT_SEED_RATIO: '2.5',
      TORRENT_SEED_MAX_HOURS: '0',
    });
    expect(tuned.TORRENT_SEED_RATIO).toBe(2.5);
    // 0 = no time cap.
    expect(tuned.TORRENT_SEED_MAX_HOURS).toBe(0);
  });

  it('accepts the env boolean spellings for the dry run', () => {
    expect(
      loadConfig({ ...BASE, TORRENT_RETENTION_DRY_RUN: 'true' })
        .TORRENT_RETENTION_DRY_RUN,
    ).toBe(true);
    expect(
      loadConfig({ ...BASE, TORRENT_RETENTION_DRY_RUN: '1' })
        .TORRENT_RETENTION_DRY_RUN,
    ).toBe(true);
    expect(
      loadConfig({ ...BASE, TORRENT_RETENTION_DRY_RUN: 'false' })
        .TORRENT_RETENTION_DRY_RUN,
    ).toBe(false);
  });

  it('rejects an unknown mode and negative limits', () => {
    expect(() =>
      loadConfig({ ...BASE, TORRENT_AFTER_IMPORT: 'forever' }),
    ).toThrow(/Invalid configuration/);
    expect(() => loadConfig({ ...BASE, TORRENT_SEED_RATIO: '-1' })).toThrow(
      /Invalid configuration/,
    );
    expect(() => loadConfig({ ...BASE, TORRENT_SEED_MAX_HOURS: '-2' })).toThrow(
      /Invalid configuration/,
    );
    expect(() => loadConfig({ ...BASE, TORRENT_SEED_RATIO: 'lots' })).toThrow(
      /Invalid configuration/,
    );
  });
});

describe('config: stalled auto-retry', () => {
  it('retries every 60 minutes and gives up after 7 days by default', () => {
    const config = loadConfig({ ...BASE });

    expect(config.STALLED_RETRY_INTERVAL_MINUTES).toBe(60);
    expect(config.STALLED_RETRY_MAX_DAYS).toBe(7);
  });

  it('accepts overrides, with 0 meaning off (interval) and no cap (days)', () => {
    const config = loadConfig({
      ...BASE,
      STALLED_RETRY_INTERVAL_MINUTES: '0',
      STALLED_RETRY_MAX_DAYS: '0',
    });

    expect(config.STALLED_RETRY_INTERVAL_MINUTES).toBe(0);
    expect(config.STALLED_RETRY_MAX_DAYS).toBe(0);
  });

  it('rejects negative or non-numeric values', () => {
    expect(() =>
      loadConfig({ ...BASE, STALLED_RETRY_INTERVAL_MINUTES: '-5' }),
    ).toThrow(/Invalid configuration/);
    expect(() =>
      loadConfig({ ...BASE, STALLED_RETRY_MAX_DAYS: 'soon' }),
    ).toThrow(/Invalid configuration/);
  });
});
