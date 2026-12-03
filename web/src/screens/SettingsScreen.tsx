import { useEffect, useState } from 'react';
import {
  api,
  type CapabilitiesInfo,
  type StorageInfo,
  type UpdateSettings,
} from '../lib/api';
import { describeError, ErrorNotice, LoadingNotice } from '../components/Status';
import { ThemeCards } from '../components/ThemeCards';
import {
  DEFAULT_THEME,
  activateTheme,
  resolveTheme,
  themeStorage,
  type ThemeId,
} from '../lib/themes';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 GB';
  const gb = bytes / 1024 ** 3;
  if (gb >= 1024) return `${(gb / 1024).toFixed(2)} TB`;
  return `${gb.toFixed(1)} GB`;
}

const LANGUAGE_CODE = /^[a-z]{2,3}$/;

/**
 * Settings — storage (disk usage + the minimum-free-space guard), the default
 * quality profile, subtitle languages, the capability tier and the UI theme
 * (T10, S1). Pointer-first: plain inputs and buttons, no keyboard dependency.
 */
export function SettingsScreen() {
  const [loaded, setLoaded] = useState(false);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [capabilities, setCapabilities] = useState<CapabilitiesInfo | null>(null);
  const [error, setError] = useState<unknown>(null);

  const [qualityProfile, setQualityProfile] = useState('auto');
  const [subtitleLanguages, setSubtitleLanguages] = useState('es');
  const [capabilityTier, setCapabilityTier] = useState('auto');
  const [minFreeGb, setMinFreeGb] = useState('20');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const [theme, setTheme] = useState<ThemeId>(DEFAULT_THEME);
  const [savedTheme, setSavedTheme] = useState<ThemeId>(DEFAULT_THEME);
  const [themeSaving, setThemeSaving] = useState(false);
  const [themeError, setThemeError] = useState<unknown>(null);

  function load(): void {
    Promise.all([api.getSettings(), api.storage(), api.capabilities()])
      .then(([settings, storageInfo, caps]) => {
        setStorage(storageInfo);
        setCapabilities(caps);
        setQualityProfile(settings.qualityProfile);
        setSubtitleLanguages(settings.subtitleLanguages.join(', '));
        setCapabilityTier(settings.capabilityTier);
        setMinFreeGb(String(settings.minFreeGb));
        // The stored theme is authoritative: opening Settings reconciles the
        // cached one with the server.
        const storedTheme = resolveTheme(settings.uiTheme);
        setTheme(storedTheme);
        setSavedTheme(storedTheme);
        activateTheme(document.documentElement, themeStorage(), storedTheme);
        setLoaded(true);
        setError(null);
      })
      .catch(setError);
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * A theme card is one tap: apply and cache it immediately (the whole screen
   * restyles under the pointer), then persist it server-wide. A failed save
   * goes back to the last saved theme, so the screen never shows a theme the
   * server does not know about.
   */
  async function chooseTheme(next: ThemeId): Promise<void> {
    if (next === theme || themeSaving) return;
    setTheme(next);
    setThemeError(null);
    activateTheme(document.documentElement, themeStorage(), next);
    setThemeSaving(true);
    try {
      await api.updateSettings({ uiTheme: next });
      setSavedTheme(next);
    } catch (err) {
      setTheme(savedTheme);
      activateTheme(document.documentElement, themeStorage(), savedTheme);
      setThemeError(err);
    } finally {
      setThemeSaving(false);
    }
  }

  async function save(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setSaving(true);
    setSaved(false);

    const body: UpdateSettings = { qualityProfile: qualityProfile as UpdateSettings['qualityProfile'] };
    const languages = subtitleLanguages
      .split(',')
      .map((code) => code.trim().toLowerCase())
      .filter((code) => LANGUAGE_CODE.test(code));
    if (languages.length > 0) body.subtitleLanguages = languages;
    body.capabilityTier = capabilityTier as UpdateSettings['capabilityTier'];
    const minFree = Number(minFreeGb);
    if (Number.isFinite(minFree) && minFree >= 0) body.minFreeGb = minFree;

    try {
      await api.updateSettings(body);
      setSaved(true);
      load();
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  }

  if (!loaded) {
    return (
      <div className="page">
        {error ? <ErrorNotice error={error} /> : <LoadingNotice />}
      </div>
    );
  }

  const usedPct =
    storage && storage.totalBytes > 0
      ? (storage.usedBytes / storage.totalBytes) * 100
      : 0;

  return (
    <div className="page">
      <header className="pagehead">
        <h1 className="pagehead__title">Settings</h1>
        <p className="pagehead__sub">Appearance, storage, subtitles and hardware.</p>
      </header>

      <div className="settings">
        <section className="settings__section" aria-labelledby="appearance-heading">
          <h2 className="field__label" id="appearance-heading">
            Appearance
          </h2>
          <div className="appearance">
            <p className="appearance__hint">
              Theme for every screen. Applies to all devices on this server; the
              TV picks it up on its next refresh. Each theme is a set of colors,
              fonts and a background, and more can be added later.
            </p>
            <ThemeCards
              value={theme}
              onChange={chooseTheme}
              busy={themeSaving}
            />
            {themeSaving && (
              <p className="field__static" role="status">
                Saving theme…
              </p>
            )}
            {themeError != null && (
              <p className="field__static" role="alert">
                {describeError(themeError)}
              </p>
            )}
          </div>
        </section>

        {storage && (
          <section className="settings__section">
            <span className="field__label">Disk space</span>
            <div className="storagebar" role="meter" aria-label="Disk usage">
              <div
                className="storagebar__fill"
                style={{ width: `${Math.min(100, usedPct)}%` }}
              />
            </div>
            <p className="field__static">
              {formatBytes(storage.usedBytes)} used of{' '}
              {formatBytes(storage.totalBytes)} · {formatBytes(storage.freeBytes)}{' '}
              free
              {storage.belowGuard ? ' · below the minimum free space' : ''}
            </p>
            <p className="field__static">
              media {formatBytes(storage.mediaBytes)} · torrents{' '}
              {formatBytes(storage.torrentsBytes)}
            </p>
          </section>
        )}

        <form className="settings__form" onSubmit={save}>
          <div className="field">
            <label className="field__label" htmlFor="quality-profile">
              Default quality profile
            </label>
            <select
              id="quality-profile"
              className="field__input"
              value={qualityProfile}
              onChange={(event) => setQualityProfile(event.target.value)}
            >
              <option value="auto">Auto</option>
              <option value="max">Max</option>
              <option value="minimal">Minimal</option>
              <option value="manual">Manual</option>
            </select>
          </div>

          <div className="field">
            <label className="field__label" htmlFor="subtitle-languages">
              Subtitle languages
            </label>
            <input
              id="subtitle-languages"
              className="field__input"
              value={subtitleLanguages}
              onChange={(event) => setSubtitleLanguages(event.target.value)}
              placeholder="es, en"
              spellCheck={false}
            />
          </div>

          <div className="field">
            <label className="field__label" htmlFor="min-free">
              Minimum free space (GB)
            </label>
            <input
              id="min-free"
              className="field__input field__input--short"
              type="number"
              min="0"
              value={minFreeGb}
              onChange={(event) => setMinFreeGb(event.target.value)}
            />
          </div>

          <div className="field">
            <label className="field__label" htmlFor="capability-tier">
              Capability tier
            </label>
            <select
              id="capability-tier"
              className="field__input"
              value={capabilityTier}
              onChange={(event) => setCapabilityTier(event.target.value)}
            >
              <option value="auto">Auto</option>
              <option value="gpu">GPU</option>
              <option value="cpu">CPU</option>
            </select>
            {capabilities && (
              <span className="field__static">
                {capabilities.tier === 'gpu' ? 'GPU' : 'CPU'} tier · video{' '}
                {capabilities.hardwareTranscode ? 'hardware' : 'software'}{' '}
                transcode · whisper {capabilities.whisperDevice}
              </span>
            )}
          </div>

          <button
            type="submit"
            className="btn btn--primary"
            disabled={saving}
          >
            {saving ? 'Saving…' : 'Save settings'}
          </button>
          {saved && <p className="field__static">Saved.</p>}
          {error != null && (
            <p className="field__static" role="alert">
              {describeError(error)}
            </p>
          )}
        </form>
      </div>
    </div>
  );
}
