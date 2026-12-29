import { useEffect, useState } from 'react';
import {
  api,
  type LibraryItem,
  type ReleaseList,
  type ReleaseOption,
} from '../lib/api';
import {
  isSelectable,
  recommendedRelease,
  releaseQualityLabel,
  releaseRows,
  replacementRows,
  switchRows,
} from '../lib/releases';
import { ErrorNotice } from './Status';

type ListState =
  | { status: 'loading' }
  | { status: 'ready'; releases: ReleaseOption[] }
  | { status: 'error'; error: unknown };

interface ReleasePickerProps {
  tmdbId: number;
  /** Movie title, for the dialog heading. */
  title: string;
  /**
   * S1/T2: the item whose file this release replaces. When present the dialog
   * is the "replace the current version" mode: the release on disk is marked
   * Current (and cannot be chosen), a lower resolution is allowed and the
   * choice starts an upgrade instead of a first download.
   */
  replaceItemId?: number;
  /** S3: a release of this movie is downloading and the choice replaces it. */
  switching?: boolean;
  onCancel: () => void;
  /** Called with the item once the backend started the download/upgrade. */
  onStarted: (item: LibraryItem) => void;
}

/**
 * S1: the advanced-download list.
 *
 * "Download" always takes the release the quality profile prefers, which can
 * be the one without the original audio (the 1080p in the request behind this
 * screen). Here the indexers' candidates are listed with what the name says
 * about them — resolution, source, codec, size, seeders, language tags — and
 * the user picks the one to download. The row marked "Recommended" is exactly
 * what Download would have taken.
 *
 * The list is data the backend already decided (`pickRelease` flags it), so
 * this dialog only presents it. Choosing sends the opaque id; the magnet never
 * reaches the browser.
 *
 * S1 (T2): the same dialog also replaces the file of a movie that is already
 * playable (`replaceItemId`). There the row flagged `current` is the release
 * on disk — marked "Current" and not chooseable — and every other release can
 * be taken, a lower resolution included.
 */
export function ReleasePicker({
  tmdbId,
  title,
  replaceItemId,
  switching = false,
  onCancel,
  onStarted,
}: ReleasePickerProps) {
  const replacing = replaceItemId !== undefined;
  const [list, setList] = useState<ListState>({ status: 'loading' });
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // Bumped by "Try again": the key of the load effect.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setList({ status: 'loading' });
    setChosen(null);
    api.releases(tmdbId).then(
      (answer: ReleaseList) => {
        if (alive) setList({ status: 'ready', releases: answer.releases });
      },
      (failure: unknown) => {
        if (alive) setList({ status: 'error', error: failure });
      },
    );
    return () => {
      alive = false;
    };
  }, [tmdbId, attempt]);

  function confirm(): void {
    if (busy || chosen === null) return;
    setBusy(true);
    setError(null);
    // The magnet never leaves the backend: it resolves the id itself, and in
    // the replace mode the same run the better-version button starts (S8).
    const start = replacing
      ? api.upgradeItem(replaceItemId, chosen)
      : api.requestDownload({ tmdbId, releaseId: chosen });
    start.then(
      ({ item }) => {
        setBusy(false);
        onStarted(item);
      },
      (failure: unknown) => {
        setBusy(false);
        setError(failure);
      },
    );
  }

  const releases = list.status === 'ready' ? list.releases : [];
  // The replace mode also marks the current row and warns about a lower
  // resolution; the download mode has neither.
  const rows = replacing
    ? replacementRows(releases)
    : switching
      ? switchRows(releases)
      : releaseRows(releases);
  const recommended =
    list.status === 'ready' ? recommendedRelease(releases) : null;

  return (
    <div className="scrim">
      <div
        className="dialog dialog--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="releases-title"
        aria-describedby="releases-desc"
      >
        <h2 className="dialog__title" id="releases-title">
          {replacing
            ? `Choose another version of “${title}”`
            : `Choose a release for “${title}”`}
        </h2>
        <p className="dialog__text" id="releases-desc">
          {replacing
            ? 'The current file stays playable until the new one is downloaded; subtitles are kept and re-synced. Picking a lower resolution is allowed — that is how a release with the original audio is chosen.'
            : switching
              ? 'The current download is paused and the release you pick starts instead. You can choose it again until the new one is ready; its files are deleted then.'
              : 'These are the releases the indexers found. “Recommended” is the one the normal Download takes; picking another one downloads that release instead.'}
        </p>

        {list.status === 'loading' && (
          <p className="dialog__text" role="status">
            Searching the indexers…
          </p>
        )}

        {list.status === 'error' && (
          <>
            <ErrorNotice error={list.error} />
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => setAttempt((value) => value + 1)}
            >
              Try again
            </button>
          </>
        )}

        {list.status === 'ready' && rows.length === 0 && (
          <p className="dialog__text" role="status">
            No release found for this movie right now. The indexers may be down
            or the movie may not be out yet —{' '}
            {replacing
              ? 'the file you have stays as it is.'
              : 'the normal Download would find nothing either.'}
          </p>
        )}

        {rows.length > 0 && (
          <fieldset className="relgroup">
            <legend className="relgroup__legend">Releases</legend>
            <ul className="rmopts">
              {rows.map((row) => (
                <li key={row.id ?? row.name}>
                  <label
                    className={`rmopt relopt${
                      row.recommended ? ' relopt--pick' : ''
                    }`}
                  >
                    <input
                      type="radio"
                      name="release"
                      value={row.id ?? ''}
                      checked={row.id !== null && chosen === row.id}
                      disabled={!isSelectable(row) || busy}
                      onChange={() => setChosen(row.id)}
                    />
                    <span className="rmopt__body">
                      <span className="relopt__head">
                        <span className="rmopt__label">{row.quality}</span>
                        {row.current && (
                          <span className="relpill relpill--current">
                            Current
                          </span>
                        )}
                        {row.previous !== null && (
                          <span className="relpill">{row.previous}</span>
                        )}
                        {row.recommended && (
                          <span className="relpill">Recommended</span>
                        )}
                        {row.indexer !== null && (
                          <span className="reltag reltag--indexer" title="Indexer">
                            {row.indexer}
                          </span>
                        )}
                      </span>
                      {row.size !== '' && (
                        <span className="rmopt__detail">
                          {row.size} · {row.seeders}
                        </span>
                      )}
                      {row.languages.length > 0 && (
                        <span className="reltags">
                          {row.languages.map((language) => (
                            <span className="reltag" key={language}>
                              {language}
                            </span>
                          ))}
                        </span>
                      )}
                      {row.note && <span className="relnote">{row.note}</span>}
                      <span className="relname" title={row.name}>
                        {row.name}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        )}

        {!replacing && !switching && recommended !== null && (
          <p className="relsummary" aria-live="polite">
            The normal Download would take {releaseQualityLabel(recommended)}.
          </p>
        )}

        {error !== null && <ErrorNotice error={error} />}

        <div className="dialog__actions">
          <button
            type="button"
            className="btn btn--ghost"
            onClick={onCancel}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={confirm}
            disabled={busy || chosen === null}
          >
            {busy
              ? 'Starting…'
              : replacing
                ? 'Replace with this release'
                : switching
                  ? 'Switch to this release'
                  : 'Download this release'}
          </button>
        </div>
      </div>
    </div>
  );
}
