/**
 * The audio-track control in the player's control row (S2).
 *
 * A release can be multi-language and the original track is often the second
 * one, so this is the only way to hear it. Pointer-first like the rest of the
 * player: the button opens a menu, every row is a large click target, and the
 * menu reuses the CC menu's styling so all three themes need no new rules.
 *
 * The control does not exist for a single-track file: there is nothing to
 * choose and the row is already crowded on a 1536×749 TV viewport.
 */

import type { AudioTrack } from '../lib/api';
import { audioTrackDetail, audioTrackLabel } from '../lib/audio-tracks';
import { AudioIcon } from './PlayerIcons';

export interface AudioMenuProps {
  tracks: readonly AudioTrack[];
  /** The track playing now, as the backend reported it. */
  selectedIndex: number | null;
  open: boolean;
  /** A renegotiation is in flight: the button waits and cannot be re-opened. */
  switching: boolean;
  onToggle: () => void;
  onSelect: (index: number) => void;
}

export function AudioMenu({
  tracks,
  selectedIndex,
  open,
  switching,
  onToggle,
  onSelect,
}: AudioMenuProps) {
  // One track (or none): the menu would list a single choice.
  if (tracks.length < 2) return null;

  const selected =
    tracks.find((track) => track.index === selectedIndex) ?? null;

  return (
    <div className="player__slot">
      <button
        type="button"
        className="player__btn player__btn--audio"
        onClick={onToggle}
        disabled={switching}
        aria-label="Audio track"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-pressed={selected !== null}
        aria-busy={switching}
      >
        <AudioIcon />
        <span className="player__btn-label">
          {switching ? 'Switching…' : 'Audio'}
        </span>
      </button>

      {open && (
        <div className="player__audiomenu" role="menu" aria-label="Audio tracks">
          {tracks.map((track) => {
            const active = track.index === selectedIndex;
            const detail = audioTrackDetail(track);
            return (
              <button
                key={track.index}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={`player__audioitem${
                  active ? ' player__audioitem--active' : ''
                }`}
                onClick={() => onSelect(track.index)}
              >
                <span className="player__audiolabel">
                  {audioTrackLabel(track)}
                  {track.isDefault ? (
                    <span className="player__audiotag">Default</span>
                  ) : null}
                </span>
                {detail !== '' && (
                  <span className="player__audiodetail">{detail}</span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
