import { useEffect, useRef, useState } from 'react';
import { api, type CleanResult, type OrphanReport } from '../lib/api';
import {
  cleanActionLabel,
  cleanErrorMessage,
  cleanResultMessage,
  cleanSummary,
  defaultCleanupSelection,
  selectedNames,
  toggleSelected,
  unresolvedWarning,
} from '../lib/cleanup';
import { formatSize } from '../lib/library';
import { describeError } from './Status';

interface CleanupDialogProps {
  onClose: () => void;
  /** Files may have been deleted: the disk numbers are stale. */
  onCleaned: () => void;
}

/**
 * S7: lists what in the download folder nothing needs and deletes the chosen
 * entries only after the user confirms. Escape and Back dismiss it; Cancel
 * takes the focus on open, so a stray OK on a TV remote deletes nothing.
 */
export function CleanupDialog({ onClose, onCleaned }: CleanupDialogProps) {
  const [report, setReport] = useState<OrphanReport | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [result, setResult] = useState<CleanResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [cleanError, setCleanError] = useState<unknown>(null);
  /** Bumped to read the list again after a failed clean. */
  const [attempt, setAttempt] = useState(0);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let alive = true;
    setReport(null);
    setLoadError(null);
    api.orphans().then(
      (loaded) => {
        if (!alive) return;
        setReport(loaded);
        setSelected(defaultCleanupSelection(loaded));
      },
      (failure: unknown) => {
        if (alive) setLoadError(failure);
      },
    );
    return () => {
      alive = false;
    };
  }, [attempt]);

  // On open, and again once a clean is over (its button was disabled).
  useEffect(() => {
    closeRef.current?.focus();
  }, [result, cleanError]);

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape' || event.key === 'Backspace') {
        event.preventDefault();
        // A running deletion cannot be cancelled: stay to show its result.
        if (!busy) onClose();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  function confirm(): void {
    if (busy || !report) return;
    const names = selectedNames(report, selected);
    if (names.length === 0) return;
    setBusy(true);
    setCleanError(null);
    api.cleanOrphans(names).then(
      (done) => {
        setBusy(false);
        setResult(done);
        onCleaned();
      },
      (failure: unknown) => {
        setBusy(false);
        setCleanError(failure);
        // The list may be stale by now: read it again.
        setReport(null);
        setAttempt((value) => value + 1);
        onCleaned();
      },
    );
  }

  const listed = result === null ? (report?.orphans ?? []) : [];
  const warning =
    result === null && report
      ? unresolvedWarning(report.unresolvedPartials)
      : null;
  const count = report ? selectedNames(report, selected).length : 0;

  return (
    <div className="scrim">
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cleanup-title"
        aria-describedby="cleanup-desc"
      >
        <h2 className="dialog__title" id="cleanup-title">
          Clean up leftover downloads
        </h2>
        <p className="dialog__text" id="cleanup-desc">
          Files in the download folder that no movie in the library needs.
          Deleting them cannot be undone, including anything you put there
          yourself.
        </p>

        {report === null && loadError === null && (
          <p className="dialog__text" role="status">
            Looking for leftovers…
          </p>
        )}
        {result === null && report !== null && listed.length === 0 && (
          <p className="dialog__text">Nothing to clean.</p>
        )}
        {warning && (
          <p className="notice notice--error" role="alert">
            {warning}
          </p>
        )}

        {listed.length > 0 && report && (
          <>
            <div className="dialog__actions cleanup__select">
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() =>
                  setSelected(new Set(listed.map((entry) => entry.name)))
                }
                disabled={busy}
              >
                Select all
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => setSelected(new Set())}
                disabled={busy}
              >
                Select none
              </button>
            </div>
            <ul className="rmopts">
              {listed.map((entry) => {
                const checked = selected.has(entry.name);
                return (
                  <li key={entry.name}>
                    <label
                      className={`rmopt${checked ? '' : ' rmopt--keep'}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSelected((current) =>
                            toggleSelected(current, entry.name),
                          )
                        }
                        disabled={busy}
                      />
                      <span className="rmopt__body">
                        <span className="rmopt__label cleanup__name">
                          {entry.name}
                        </span>
                        {entry.active && (
                          <span className="rmopt__detail">
                            Still active in qBittorrent, so it may be your only
                            copy. Deleting it also removes it there.
                          </span>
                        )}
                      </span>
                      <span className="rmopt__meta">
                        {formatSize(entry.bytes)}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <p className="rmsummary" aria-live="polite">
              {cleanSummary(report, selected)}
            </p>
          </>
        )}

        {result !== null && (
          <p className="rmsummary" role="status">
            {cleanResultMessage(result)}
          </p>
        )}

        {cleanError !== null && (
          <p className="notice notice--error" role="alert">
            {cleanErrorMessage(cleanError, 'clean') ??
              describeError(cleanError)}
          </p>
        )}
        {loadError !== null && (
          <p className="notice notice--error" role="alert">
            {cleanErrorMessage(loadError, 'load') ?? describeError(loadError)}
          </p>
        )}

        <div className="dialog__actions">
          <button
            ref={closeRef}
            type="button"
            className="btn btn--ghost"
            onClick={onClose}
            disabled={busy}
          >
            {result !== null || listed.length === 0 ? 'Close' : 'Cancel'}
          </button>
          {listed.length > 0 && report && (
            <button
              type="button"
              className="btn btn--primary"
              onClick={confirm}
              disabled={busy || count === 0}
            >
              {busy ? 'Deleting…' : cleanActionLabel(count)}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
