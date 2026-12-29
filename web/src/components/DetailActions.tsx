import type { ReactNode } from 'react';
import { libraryToggle } from '../lib/library';

/** A decorative stroked icon of the action row. */
function Icon({ d, solid = false }: { d: string; solid?: boolean }) {
  return (
    <svg
      className="detail__icon"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      aria-hidden="true"
      fill={solid ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d} />
    </svg>
  );
}

const PLAY = 'M7 4.5v15L19.5 12z';

/** The link-like way back, above the title. */
export function BackLink({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" className="detail__back" onClick={onBack}>
      ‹ Back
    </button>
  );
}

/** "In library" / "Add to library" (S6), drawn with a bookmark. */
export function BookmarkToggle({
  inLibrary,
  title,
  busy,
  onToggle,
}: {
  inLibrary: boolean;
  title: string;
  busy: boolean;
  onToggle: () => void;
}) {
  const toggle = libraryToggle(inLibrary, title);
  return (
    <button
      type="button"
      className="btn btn--ghost detail__bookmark"
      aria-pressed={toggle.pressed}
      aria-label={toggle.label}
      title={toggle.label}
      disabled={busy}
      onClick={onToggle}
    >
      <Icon d="M6 3h12v18l-6-4.5L6 21z" solid={inLibrary} />
      {inLibrary ? 'In library' : 'Add to library'}
    </button>
  );
}

interface DetailActionsProps {
  /** Play replaces Download as the primary action. */
  playable: boolean;
  /** A download request is in flight. */
  requesting: boolean;
  onPlay: () => void;
  onDownload: () => void;
  /** `null` when the movie has no trailer. */
  onTrailer: (() => void) | null;
  /** Library, lists and options: the quieter actions. */
  children: ReactNode;
}

/** The action row: DOM order is the visual and the keyboard order. */
export function DetailActions({
  playable,
  requesting,
  onPlay,
  onDownload,
  onTrailer,
  children,
}: DetailActionsProps) {
  return (
    <div className="detail__actions">
      {playable ? (
        <button type="button" className="btn btn--primary" onClick={onPlay}>
          <Icon d={PLAY} solid />
          Play
        </button>
      ) : (
        <button
          type="button"
          className="btn btn--primary"
          disabled={requesting}
          onClick={onDownload}
          title="Search indexers and start the download"
        >
          <Icon d="M12 3v12m-5-5 5 5 5-5M4 20h16" />
          {requesting ? 'Requesting…' : 'Download'}
        </button>
      )}
      {onTrailer && (
        <button type="button" className="btn btn--ghost" onClick={onTrailer}>
          <Icon d={PLAY} />
          Trailer
        </button>
      )}
      <span className="detail__separator" aria-hidden="true" />
      {children}
    </div>
  );
}
