/**
 * The box shared by the player's Audio and Subtitles panels (S2, S4): icon,
 * title, a round close button and a body. It is positioned against
 * `.player__controls`, just above the seek bar (a bottom sheet on a phone), and
 * stays a child of it so hovering the panel keeps the overlay visible.
 */

import type { ReactNode } from 'react';
import { CloseIcon } from './PlayerIcons';

export interface PlayerPanelProps {
  title: string;
  icon: ReactNode;
  variant: 'audio' | 'subtitles';
  onClose: () => void;
  children: ReactNode;
}

export function PlayerPanel({
  title,
  icon,
  variant,
  onClose,
  children,
}: PlayerPanelProps) {
  return (
    <div
      className={`player__panel player__panel--${variant}`}
      role="dialog"
      aria-label={title}
    >
      <div className="player__panel-head">
        {icon}
        <span className="player__panel-title">{title}</span>
        <button
          type="button"
          className="player__panel-close"
          onClick={onClose}
          aria-label="Close"
        >
          <CloseIcon />
        </button>
      </div>
      <div className="player__panel-body">{children}</div>
    </div>
  );
}
