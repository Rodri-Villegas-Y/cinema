import { useEffect, useState } from 'react';
import {
  api,
  ApiError,
  type CapabilitiesInfo,
  type StorageInfo,
  type UpdateSettings,
  type UserList,
} from '../lib/api';
import { describeError, ErrorNotice, LoadingNotice } from '../components/Status';
import { ThemeCards } from '../components/ThemeCards';
import { CleanupDialog } from '../components/CleanupDialog';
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
  const [cleaning, setCleaning] = useState(false);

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

  // S1: the user's named library segments, managed right here.
  const [lists, setLists] = useState<UserList[]>([]);
  const [newListName, setNewListName] = useState('');
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
  const [listBusy, setListBusy] = useState(false);
  const [listError, setListError] = useState<unknown>(null);

  function load(): void {
    Promise.all([
      api.getSettings(),
      api.storage(),
      api.capabilities(),
      api.lists(),
    ])
      .then(([settings, storageInfo, caps, listsInfo]) => {
        setStorage(storageInfo);
        setCapabilities(caps);
        setLists(listsInfo.lists);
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

  /** Only the disk numbers: reloading the form would drop unsaved edits. */
  function refreshStorage(): void {
    api.storage().then(setStorage, setError);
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

  /** S1: a duplicate name is the one failure the user can fix by typing. */
  function describeListError(err: unknown): string {
    if (err instanceof ApiError && err.code === 'name_taken') {
      return 'A list with that name already exists.';
    }
    return describeError(err);
  }

  async function createList(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    const name = newListName.trim();
    if (!name || listBusy) return;
    setListBusy(true);
    setListError(null);
    try {
      const { list } = await api.createList(name);
      setLists((prev) => [...prev, list]);
      setNewListName('');
    } catch (err) {
      setListError(err);
    } finally {
      setListBusy(false);
    }
  }

  async function saveRename(listId: number): Promise<void> {
    const name = renaming?.name.trim();
    if (!renaming || !name || listBusy) return;
    setListBusy(true);
    setListError(null);
    try {
      const { list } = await api.renameList(listId, name);
      setLists((prev) => prev.map((l) => (l.id === list.id ? list : l)));
      setRenaming(null);
    } catch (err) {
      setListError(err);
    } finally {
      setListBusy(false);
    }
  }

  /** Deleting a list keeps every movie (S5): one tap, nothing to confirm. */
  async function removeList(listId: number): Promise<void> {
    if (listBusy) return;
    setListBusy(true);
    setListError(null);
    try {
      await api.deleteList(listId);
      setLists((prev) => prev.filter((l) => l.id !== listId));
    } catch (err) {
      setListError(err);
    } finally {
      setListBusy(false);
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

        <section
          className="settings__section"
          aria-labelledby="lists-heading"
        >
          <h2 className="field__label" id="lists-heading">
            Lists
          </h2>
          <p className="field__static">
            Named groups for your library (e.g. koreanas). A movie joins a list
            from its detail screen, and the Library screen shows one card per
            list. Deleting a list never deletes movies.
          </p>
          <form className="settings__form" onSubmit={createList}>
            <div className="field">
              <label className="field__label" htmlFor="new-list">
                New list
              </label>
              <input
                id="new-list"
                className="field__input"
                value={newListName}
                onChange={(event) => setNewListName(event.target.value)}
                placeholder="koreanas"
                spellCheck={false}
                disabled={listBusy}
              />
            </div>
            <button
              type="submit"
              className="btn btn--primary"
              disabled={listBusy || !newListName.trim()}
            >
              {listBusy ? 'Saving…' : 'Add list'}
            </button>
          </form>
          {lists.length === 0 && (
            <p className="field__static">
              No lists yet — the Library shows every movie together.
            </p>
          )}
          {lists.map((list) => (
            <div className="field" key={list.id}>
              {renaming?.id === list.id ? (
                <>
                  <input
                    className="field__input"
                    value={renaming.name}
                    onChange={(event) =>
                      setRenaming({ id: list.id, name: event.target.value })
                    }
                    aria-label={`Rename ${list.name}`}
                    spellCheck={false}
                    disabled={listBusy}
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => saveRename(list.id)}
                    disabled={listBusy || !renaming.name.trim()}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost"
                    onClick={() => setRenaming(null)}
                    disabled={listBusy}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <span className="field__label">{list.name}</span>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setRenaming({ id: list.id, name: list.name })}
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost"
                    onClick={() => removeList(list.id)}
                    disabled={listBusy}
                  >
                    Delete
                  </button>
                </>
              )}
            </div>
          ))}
          {listError != null && (
            <p className="field__static" role="alert">
              {describeListError(listError)}
            </p>
          )}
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
            <div>
              <button
                type="button"
                className="btn"
                onClick={() => setCleaning(true)}
              >
                Clean up leftover downloads
              </button>
            </div>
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

      {cleaning && (
        <CleanupDialog
          onClose={() => setCleaning(false)}
          onCleaned={refreshStorage}
        />
      )}
    </div>
  );
}
