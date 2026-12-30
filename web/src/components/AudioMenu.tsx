/**
 * The audio-track control in the player's control row (S2).
 *
 * A release can be multi-language and the original track is often the second
 * one, so this is the only way to hear it. Pointer-first like the rest of the
 * player: the button opens a panel with one card per track, side by side, and
 * previous/next arrows appear when they do not fit.
 *
 * The control does not exist for a single-track file: there is nothing to
 * choose and the row is already crowded on a 1536×749 TV viewport.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AudioTrack } from '../lib/api';
import { audioCardText } from '../lib/audio-tracks';
import { stepFor } from '../lib/edge-scroll';
import { AudioIcon, CheckIcon, ChevronIcon } from './PlayerIcons';
import { PlayerPanel } from './PlayerPanel';

export interface AudioMenuProps {
  tracks: readonly AudioTrack[];
  /** The track playing now, as the backend reported it. */
  selectedIndex: number | null;
  open: boolean;
  /** A renegotiation is in flight: the button waits and cannot be re-opened. */
  switching: boolean;
  /** Opens or closes the panel (also its close button). */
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
  // One track (or none): the panel would list a single choice.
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
        aria-haspopup="dialog"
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
        <PlayerPanel
          title="Audio"
          icon={<AudioIcon />}
          variant="audio"
          onClose={onToggle}
        >
          <AudioCards
            tracks={tracks}
            selectedIndex={selectedIndex}
            onSelect={onSelect}
          />
        </PlayerPanel>
      )}
    </div>
  );
}

/** The row of cards; mounted with the panel, so it starts on the selection. */
function AudioCards({
  tracks,
  selectedIndex,
  onSelect,
}: Pick<AudioMenuProps, 'tracks' | 'selectedIndex' | 'onSelect'>) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [arrows, setArrows] = useState({
    overflow: false,
    back: false,
    forward: false,
  });

  const syncArrows = useCallback(() => {
    const shell = shellRef.current;
    const track = trackRef.current;
    if (!shell || !track) return;
    const maxScroll = track.scrollWidth - track.clientWidth;
    setArrows({
      // Against the whole row: the arrows themselves take room from the track.
      overflow: track.scrollWidth > shell.clientWidth + 1,
      back: track.scrollLeft > 4,
      forward: track.scrollLeft < maxScroll - 4,
    });
  }, []);

  const scroll = (direction: -1 | 1) => {
    const track = trackRef.current;
    if (!track) return;
    track.scrollBy({
      left: direction * stepFor(track.clientWidth),
      behavior: 'smooth',
    });
  };

  // Bring the selected card into view, again once the arrows narrow the track.
  // `scrollLeft` rather than `scrollIntoView`, which would also scroll the
  // stage and the page.
  useLayoutEffect(() => {
    const track = trackRef.current;
    const card = track?.querySelector<HTMLElement>('[aria-checked="true"]');
    if (track && card) {
      track.scrollLeft =
        card.offsetLeft - (track.clientWidth - card.offsetWidth) / 2;
    }
    syncArrows();
  }, [arrows.overflow, syncArrows]);

  useEffect(() => {
    window.addEventListener('resize', syncArrows);
    document.addEventListener('fullscreenchange', syncArrows);
    return () => {
      window.removeEventListener('resize', syncArrows);
      document.removeEventListener('fullscreenchange', syncArrows);
    };
  }, [syncArrows]);

  return (
    <div className="player__cards-shell" ref={shellRef}>
      {arrows.overflow && (
        <button
          type="button"
          className="player__cards-arrow"
          onClick={() => scroll(-1)}
          disabled={!arrows.back}
          aria-label="Previous audio tracks"
        >
          <ChevronIcon />
        </button>
      )}
      <div
        className="player__cards"
        ref={trackRef}
        onScroll={syncArrows}
        role="radiogroup"
        aria-label="Audio tracks"
      >
        {tracks.map((track) => {
          const active = track.index === selectedIndex;
          const { title, detail } = audioCardText(track);
          return (
            <button
              key={track.index}
              type="button"
              role="radio"
              aria-checked={active}
              className={`player__choice player__card${
                active ? ' player__choice--active' : ''
              }`}
              onClick={() => onSelect(track.index)}
              title={[title, detail].filter(Boolean).join(' · ')}
            >
              <span className="player__choice-title">{title}</span>
              {detail !== '' && (
                <span className="player__choice-detail">{detail}</span>
              )}
              {active && <CheckIcon className="player__check" />}
            </button>
          );
        })}
      </div>
      {arrows.overflow && (
        <button
          type="button"
          className="player__cards-arrow"
          onClick={() => scroll(1)}
          disabled={!arrows.forward}
          aria-label="Next audio tracks"
        >
          <ChevronIcon className="player__icon--forward" />
        </button>
      )}
    </div>
  );
}
