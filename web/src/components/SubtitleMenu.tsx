/**
 * The subtitles control that lives in the player's reserved `.player__slot`.
 *
 * Pointer-first, like the rest of the player: the button opens a menu of
 * tracks (plus “Off”) and, once a track is selected, a ±0.5 s timing control.
 * The TV remote has no key events, so every entry is a large click target and
 * nothing here needs focus to work.
 */

import type { SubtitleTrack } from '../lib/api';
import { OFFSET_STEP_MS, formatOffset, trackLabel } from '../lib/subtitles';
import { SubtitlesIcon } from './PlayerIcons';

export interface SubtitleMenuProps {
  tracks: readonly SubtitleTrack[];
  selectedTrackId: number | null;
  open: boolean;
  /** A PUT is in flight: the offset buttons wait for the answer. */
  offsetBusy: boolean;
  onToggle: () => void;
  /** `null` selects “Off”. */
  onSelect: (trackId: number | null) => void;
  onShiftOffset: (deltaMs: number) => void;
}

export function SubtitleMenu({
  tracks,
  selectedTrackId,
  open,
  offsetBusy,
  onToggle,
  onSelect,
  onShiftOffset,
}: SubtitleMenuProps) {
  if (tracks.length === 0) {
    return (
      <div className="player__slot">
        <button
          type="button"
          className="player__btn player__btn--cc"
          disabled
          title="No subtitles yet"
          aria-label="No subtitles yet"
        >
          <SubtitlesIcon />
          <span className="player__btn-label">No subtitles yet</span>
        </button>
      </div>
    );
  }

  const selected = tracks.find((track) => track.id === selectedTrackId) ?? null;

  return (
    <div className="player__slot">
      <button
        type="button"
        className="player__btn player__btn--cc"
        onClick={onToggle}
        aria-label="Subtitles"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-pressed={selected !== null}
      >
        <SubtitlesIcon />
        <span className="player__btn-label">CC</span>
      </button>

      {open && (
        <div className="player__ccmenu" role="menu" aria-label="Subtitles">
          <button
            type="button"
            role="menuitemradio"
            aria-checked={selected === null}
            className={`player__ccitem${
              selected === null ? ' player__ccitem--active' : ''
            }`}
            onClick={() => onSelect(null)}
          >
            Off
          </button>

          {tracks.map((track) => (
            <button
              key={track.id}
              type="button"
              role="menuitemradio"
              aria-checked={track.id === selectedTrackId}
              className={`player__ccitem${
                track.id === selectedTrackId ? ' player__ccitem--active' : ''
              }`}
              onClick={() => onSelect(track.id)}
            >
              {trackLabel(track)}
            </button>
          ))}

          {selected && (
            <div className="player__ccoffset">
              <button
                type="button"
                className="player__ccstep"
                onClick={() => onShiftOffset(-OFFSET_STEP_MS)}
                disabled={offsetBusy}
                aria-label="Subtitles 0.5 seconds earlier"
              >
                −0.5 s
              </button>
              <span
                className={
                  selected.offsetMs === 0
                    ? 'player__ccvalue'
                    : 'player__ccvalue player__ccvalue--shifted'
                }
                aria-live="polite"
              >
                {formatOffset(selected.offsetMs)}
              </span>
              <button
                type="button"
                className="player__ccstep"
                onClick={() => onShiftOffset(OFFSET_STEP_MS)}
                disabled={offsetBusy}
                aria-label="Subtitles 0.5 seconds later"
              >
                +0.5 s
              </button>
              {selected.offsetMs !== 0 && (
                // A stored offset persists silently across plays: one click to
                // get back to the file's own timing (L28).
                <button
                  type="button"
                  className="player__ccstep player__ccreset"
                  onClick={() => onShiftOffset(-selected.offsetMs)}
                  disabled={offsetBusy}
                  aria-label="Reset the subtitle offset to zero"
                >
                  Reset
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
